"""Tests for max_streams=1 DVR conflict resolution, VOD pause/yield, and playback checks."""

import tempfile
import uuid
from datetime import timedelta
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIRequestFactory, force_authenticate

from apps.channels.api_views import RecordingViewSet
from apps.channels.models import Channel, ChannelStream, Recording, Stream
from apps.channels.recording_conflicts import (
    TURNAROUND_SECONDS,
    analyze_recording_conflicts,
    check_playback_conflict,
    download_yield_key,
    preempt_playback_for_recording,
    request_vod_download_yield,
)
from apps.downloads import tasks as download_tasks
from apps.downloads.models import VodDownload
from apps.m3u.models import M3UAccount, M3UAccountProfile, ServerGroup
from core.utils import RedisClient


def _make_admin():
    User = get_user_model()
    user, _ = User.objects.get_or_create(
        username="conflict_test_admin",
        defaults={"user_level": User.UserLevel.ADMIN},
    )
    user.set_password("pass")
    user.save()
    return user


def _make_single_session_channel(name, account=None, max_streams=1, channel_number=1):
    if account is None:
        account = M3UAccount.objects.create(
            name=f"Acc-{name}",
            server_url="http://provider.test",
            account_type="XC",
            max_streams=max_streams,
            is_active=True,
        )
        profile = account.profiles.first()
        profile.max_streams = max_streams
        profile.is_active = True
        profile.save()
    stream = Stream.objects.create(
        name=f"Stream-{name}",
        url=f"http://provider.test/live/u/p/{channel_number}.ts",
        m3u_account=account,
    )
    channel = Channel.objects.create(channel_number=channel_number, name=name)
    ChannelStream.objects.create(channel=channel, stream=stream, order=0)
    return channel, account


class RecordingConflictAnalysisTests(TestCase):
    def setUp(self):
        self.now = timezone.now()
        self.ch1, self.account = _make_single_session_channel("TF1", max_streams=1, channel_number=1)
        self.ch2, _ = _make_single_session_channel("France 2", account=self.account, channel_number=2)
        self.user = _make_admin()
        self.factory = APIRequestFactory()

    def test_before_conflict_allows_cut_before_only_when_not_started(self):
        a_start = self.now + timedelta(minutes=30)
        a_end = self.now + timedelta(minutes=90)
        rec_a = Recording.objects.create(
            channel=self.ch1,
            start_time=a_start,
            end_time=a_end,
            custom_properties={"program": {"title": "Film A"}},
        )

        b_start = self.now + timedelta(minutes=60)
        b_end = self.now + timedelta(minutes=120)
        result = analyze_recording_conflicts(self.ch2, b_start, b_end, now=self.now)

        self.assertTrue(result["has_conflict"])
        self.assertTrue(result["is_single_session"])
        self.assertEqual(len(result["before_conflicts"]), 1)
        actions = {r["action"]: r for r in result["resolutions"]}
        self.assertIn("cut_before", actions)
        self.assertIn("start_after", actions)
        self.assertEqual(
            actions["cut_before"]["adjustments"][0]["new_end_time"],
            (b_start - timedelta(seconds=TURNAROUND_SECONDS)).isoformat(),
        )
        self.assertEqual(
            actions["start_after"]["proposed_start_time"],
            (a_end + timedelta(seconds=TURNAROUND_SECONDS)).isoformat(),
        )
        self.assertEqual(actions["cut_before"]["adjustments"][0]["id"], rec_a.id)

    def test_before_conflict_already_started_never_offers_cut_before(self):
        a_start = self.now - timedelta(minutes=15)
        a_end = self.now + timedelta(minutes=45)
        Recording.objects.create(
            channel=self.ch1,
            start_time=a_start,
            end_time=a_end,
            custom_properties={"status": "recording", "program": {"title": "Live A"}},
        )

        b_start = self.now + timedelta(minutes=20)
        b_end = self.now + timedelta(minutes=80)
        result = analyze_recording_conflicts(self.ch2, b_start, b_end, now=self.now)

        self.assertTrue(result["has_conflict"])
        actions = {r["action"]: r for r in result["resolutions"]}
        self.assertNotIn("cut_before", actions)
        self.assertNotIn("replace_existing", actions)
        self.assertIn("start_after", actions)

    def test_after_conflict_offers_end_before_and_cut_after(self):
        c_start = self.now + timedelta(minutes=90)
        c_end = self.now + timedelta(minutes=150)
        Recording.objects.create(
            channel=self.ch1,
            start_time=c_start,
            end_time=c_end,
            custom_properties={"program": {"title": "Série C"}},
        )

        b_start = self.now + timedelta(minutes=40)
        b_end = self.now + timedelta(minutes=110)
        result = analyze_recording_conflicts(self.ch2, b_start, b_end, now=self.now)

        actions = {r["action"]: r for r in result["resolutions"]}
        self.assertIn("end_before", actions)
        self.assertIn("cut_after", actions)
        self.assertEqual(
            actions["end_before"]["proposed_end_time"],
            (c_start - timedelta(seconds=TURNAROUND_SECONDS)).isoformat(),
        )
        self.assertEqual(
            actions["cut_after"]["adjustments"][0]["new_start_time"],
            (b_end + timedelta(seconds=TURNAROUND_SECONDS)).isoformat(),
        )

    def test_double_overlap_not_started_recommends_cut_both_and_offers_free_window(self):
        rec_a = Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=20),
            end_time=self.now + timedelta(minutes=70),
            custom_properties={"program": {"title": "Avant A"}},
        )
        rec_c = Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=100),
            end_time=self.now + timedelta(minutes=160),
            custom_properties={"program": {"title": "Après C"}},
        )

        b_start = self.now + timedelta(minutes=50)
        b_end = self.now + timedelta(minutes=120)
        result = analyze_recording_conflicts(self.ch2, b_start, b_end, now=self.now)

        actions = {r["action"]: r for r in result["resolutions"]}
        self.assertIn("cut_both", actions)
        self.assertTrue(actions["cut_both"]["recommended"])
        self.assertIn("free_window", actions)
        self.assertEqual(actions["cut_both"]["proposed_start_time"], b_start.isoformat())
        self.assertEqual(actions["cut_both"]["proposed_end_time"], b_end.isoformat())

        # Apply cut_both via RecordingViewSet.create and verify DB + signal rescheduling
        request = self.factory.post(
            "/api/channels/recordings/",
            {
                "channel": self.ch2.id,
                "start_time": b_start.isoformat(),
                "end_time": b_end.isoformat(),
                "custom_properties": {"program": {"title": "Nouveau B"}},
                "conflict_resolution": actions["cut_both"],
            },
            format="json",
        )
        force_authenticate(request, user=self.user)
        response = RecordingViewSet.as_view({"post": "create"})(request)
        self.assertEqual(response.status_code, 201)

        rec_a.refresh_from_db()
        rec_c.refresh_from_db()
        self.assertEqual(rec_a.end_time, b_start - timedelta(seconds=TURNAROUND_SECONDS))
        self.assertEqual(rec_c.start_time, b_end + timedelta(seconds=TURNAROUND_SECONDS))

    def test_double_overlap_when_before_already_started_forbids_cut_both(self):
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now - timedelta(minutes=10),
            end_time=self.now + timedelta(minutes=50),
            custom_properties={"status": "recording", "program": {"title": "En cours A"}},
        )
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=80),
            end_time=self.now + timedelta(minutes=140),
            custom_properties={"program": {"title": "Après C"}},
        )

        b_start = self.now + timedelta(minutes=30)
        b_end = self.now + timedelta(minutes=100)
        result = analyze_recording_conflicts(self.ch2, b_start, b_end, now=self.now)

        actions = {r["action"]: r for r in result["resolutions"]}
        self.assertNotIn("cut_both", actions)
        self.assertIn("start_after_and_cut_after", actions)
        self.assertIn("free_window", actions)

    def test_independent_second_account_has_no_conflict(self):
        ch_other, _ = _make_single_session_channel("Arte", max_streams=1, channel_number=3)
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=20),
            end_time=self.now + timedelta(minutes=80),
        )
        result = analyze_recording_conflicts(
            ch_other,
            self.now + timedelta(minutes=30),
            self.now + timedelta(minutes=60),
            now=self.now,
        )
        self.assertFalse(result["has_conflict"])

    def test_shared_server_group_credential_pool_detects_conflict(self):
        group = ServerGroup.objects.create(name="SharedGroup")
        self.account.server_group = group
        self.account.save()

        acc2 = M3UAccount.objects.create(
            name="Acc-Mirror",
            server_url="http://provider2.test",
            account_type="XC",
            username="sameuser",
            password="samepass",
            max_streams=1,
            server_group=group,
            is_active=True,
        )
        self.account.username = "sameuser"
        self.account.password = "samepass"
        self.account.save()

        p2 = acc2.profiles.first()
        p2.max_streams = 1
        p2.is_active = True
        p2.save()

        ch_mirror, _ = _make_single_session_channel("Mirror", account=acc2, channel_number=4)
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=20),
            end_time=self.now + timedelta(minutes=80),
        )
        result = analyze_recording_conflicts(
            ch_mirror,
            self.now + timedelta(minutes=30),
            self.now + timedelta(minutes=60),
            now=self.now,
        )
        self.assertTrue(result["has_conflict"])

    def test_check_conflicts_and_playback_check_endpoints(self):
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=2),
            end_time=self.now + timedelta(minutes=60),
            custom_properties={"program": {"title": "Film 1"}},
        )
        check_req = self.factory.post(
            "/api/channels/recordings/check-conflicts/",
            {
                "channel": self.ch2.id,
                "start_time": (self.now + timedelta(minutes=30)).isoformat(),
                "end_time": (self.now + timedelta(minutes=90)).isoformat(),
            },
            format="json",
        )
        force_authenticate(check_req, user=self.user)
        check_res = RecordingViewSet.as_view({"post": "check_conflicts"})(check_req)
        self.assertEqual(check_res.status_code, 200)
        self.assertTrue(check_res.data["has_conflict"])
        self.assertEqual(len(check_res.data["before_conflicts"]), 1)

        pb_req = self.factory.post(
            "/api/channels/recordings/playback-check/",
            {"content_type": "live", "channel_id": self.ch2.id},
            format="json",
        )
        force_authenticate(pb_req, user=self.user)
        pb_res = RecordingViewSet.as_view({"post": "playback_check"})(pb_req)
        self.assertEqual(pb_res.status_code, 200)
        self.assertTrue(pb_res.data["has_conflict"])
        self.assertEqual(pb_res.data["severity"], "warning")


class PlaybackAndDownloadPriorityTests(TestCase):
    def setUp(self):
        self.now = timezone.now()
        self.redis = RedisClient.get_client()
        self.redis.flushdb()
        self.ch1, self.account = _make_single_session_channel("Ch1", max_streams=1, channel_number=10)
        self.ch2, _ = _make_single_session_channel("Ch2", account=self.account, channel_number=11)
        self.profile = self.account.profiles.first()

    def tearDown(self):
        self.redis.flushdb()

    def test_playback_check_live_same_channel_vs_other_channel_and_imminent(self):
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now - timedelta(minutes=5),
            end_time=self.now + timedelta(minutes=50),
            custom_properties={"status": "recording", "program": {"title": "Show 1"}},
        )
        same = check_playback_conflict("live", channel_id=self.ch1.id, now=self.now)
        self.assertFalse(same["has_conflict"])
        self.assertTrue(same["same_channel_recording"])

        other = check_playback_conflict("live", channel_id=self.ch2.id, now=self.now)
        self.assertTrue(other["has_conflict"])
        self.assertEqual(other["severity"], "blocked")
        self.assertIsNotNone(other["active_recording"])

    def test_playback_check_warns_for_imminent_recording_within_5_min(self):
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=3),
            end_time=self.now + timedelta(minutes=60),
            custom_properties={"program": {"title": "Imminent Show"}},
        )
        res = check_playback_conflict("live", channel_id=self.ch2.id, now=self.now)
        self.assertTrue(res["has_conflict"])
        self.assertEqual(res["severity"], "warning")
        self.assertIsNotNone(res["upcoming_recording"])

    def test_download_yields_to_imminent_dvr_without_losing_part_file(self):
        Recording.objects.create(
            channel=self.ch1,
            start_time=self.now + timedelta(minutes=2),
            end_time=self.now + timedelta(minutes=60),
            custom_properties={"program": {"title": "Film DVR"}},
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            with mock.patch.dict("os.environ", {"DISPATCHARR_DOWNLOADS_DIR": tmpdir}):
                row = VodDownload.objects.create(
                    content_type="movie",
                    content_uuid=uuid.uuid4(),
                    title="Dune (2021)",
                    status="downloading",
                    relative_path="Films/Dune (2021).mkv",
                )
                part_path = Path(tmpdir) / "Films" / "Dune (2021).mkv.part"
                part_path.parent.mkdir(parents=True, exist_ok=True)
                part_path.write_bytes(b"partial")

                relation = mock.Mock(
                    stream_id="42",
                    container_extension="mkv",
                    get_stream_url=lambda p: "http://provider.test/movie/u/p/42.mkv",
                )
                content = mock.Mock(
                    name="Dune",
                    year=2021,
                    m3u_relations=mock.Mock(filter=mock.Mock(return_value=[relation])),
                )
                selected = {
                    "content_obj": content,
                    "m3u_account": self.account,
                    "m3u_profile": self.profile,
                    "final_stream_url": "http://provider.test/movie/u/p/42.mkv",
                }

                def fake_fetch(url, headers, part, on_progress, **kwargs):
                    on_progress(7, 100)
                    return 7

                with (
                    mock.patch.object(download_tasks, "_claim", return_value=True),
                    mock.patch.object(download_tasks, "_reserve", return_value=(selected, self.redis)),
                    mock.patch.object(download_tasks, "fetch", side_effect=fake_fetch),
                    mock.patch.object(download_tasks, "enqueue") as enqueue_mock,
                    mock.patch.object(download_tasks, "release_profile_slot") as release_mock,
                ):
                    self.redis.set(f"downloads:slot:{row.id}", self.profile.id)
                    download_tasks._run(row.id)

                row.refresh_from_db()
                self.assertEqual(row.status, "queued")
                self.assertEqual(row.attempts, 0)
                self.assertIn("enregistrement TV", row.error)
                self.assertTrue(part_path.exists())
                enqueue_mock.assert_called_once_with(row.id, countdown=download_tasks.PREEMPT_RETRY_SECONDS)
                release_mock.assert_called_once_with(self.profile.id, self.redis)

    def test_playback_yields_active_vod_download_and_preempts_streams_for_dvr(self):
        row = VodDownload.objects.create(
            content_type="movie",
            content_uuid=uuid.uuid4(),
            title="Movie",
            status="downloading",
        )
        self.redis.set(f"downloads:slot:{row.id}", self.profile.id)

        def _fake_sleep(_):
            self.redis.delete(f"downloads:slot:{row.id}")

        with mock.patch("apps.channels.recording_conflicts.time.sleep", side_effect=_fake_sleep):
            yielded = request_vod_download_yield([self.profile], redis_client=self.redis, wait_seconds=1.0)
        self.assertTrue(yielded)
        self.assertTrue(self.redis.exists(download_yield_key(self.profile.id)))

        # Now simulate full pool with active live channel & active VOD playback client
        self.redis.set(f"profile_connections:{self.profile.id}", "1")
        self.redis.hset(
            f"live:channel:{self.ch2.id}:metadata",
            mapping={"m3u_profile": str(self.profile.id), "recording": "0"},
        )
        self.redis.hset(
            "vod_proxy:connection:movie:abc:vod-client-1",
            mapping={"m3u_profile_id": str(self.profile.id), "client_id": "vod-client-1"},
        )

        with (
            mock.patch("apps.proxy.live_proxy.services.channel_service.ChannelService.stop_channel") as stop_ch,
            mock.patch("apps.channels.recording_conflicts.time.sleep"),
            mock.patch("core.utils.send_websocket_update"),
        ):
            res = preempt_playback_for_recording(self.ch1, recording_id=99, redis_client=self.redis)

        self.assertEqual(res["live_stopped"], 1)
        self.assertEqual(res["vod_stopped"], 1)
        stop_ch.assert_called_once_with(str(self.ch2.uuid))
        self.assertTrue(self.redis.exists("vod_proxy:client:vod-client-1:stop"))
