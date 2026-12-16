"""Tests for quick auto-import by provider category and duplicate channel cleanup."""

from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.channels.models import (
    Channel,
    ChannelGroup,
    ChannelGroupM3UAccount,
    ChannelProfile,
    ChannelStream,
    Recording,
    Stream,
)
from apps.channels.tasks import (
    bulk_create_channels_from_streams,
    cleanup_duplicate_channels,
)
from apps.m3u.models import M3UAccount


def _make_admin(username="import_admin"):
    User = get_user_model()
    user, _ = User.objects.get_or_create(
        username=username,
        defaults={"user_level": User.UserLevel.ADMIN},
    )
    user.set_password("pass")
    user.save()
    return user


class ChannelAutoImportAndCleanupTests(TestCase):
    def setUp(self):
        self.admin = _make_admin()
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

        self.m3u = M3UAccount.objects.create(name="Atlas", account_type="STD", is_active=True)
        self.group_sports = ChannelGroup.objects.create(name="SPORT FR")
        self.group_canada = ChannelGroup.objects.create(name="CANADA")
        self.profile = ChannelProfile.objects.create(name="Default")

        self.s1 = Stream.objects.create(
            name="FR | BEIN SPORT 1",
            m3u_account=self.m3u,
            channel_group=self.group_sports,
            stream_hash="h1",
            stream_chno=101,
        )
        self.s2 = Stream.objects.create(
            name="CA | TSN 1",
            m3u_account=self.m3u,
            channel_group=self.group_canada,
            stream_hash="h2",
            stream_chno=201,
        )
        self.s3_dup_name = Stream.objects.create(
            name="CA | TSN 1",
            m3u_account=self.m3u,
            channel_group=self.group_canada,
            stream_hash="h3",
        )
        self.s4_stale = Stream.objects.create(
            name="Old Channel",
            m3u_account=self.m3u,
            channel_group=self.group_canada,
            stream_hash="h4",
            is_stale=True,
        )

    def test_auto_import_preview_and_execute_preserves_provider_categories(self):
        preview_resp = self.client.post(
            "/api/channels/channels/auto-import/preview/",
            {
                "m3u_account_ids": [self.m3u.id],
                "only_unassigned": True,
                "hide_stale": True,
                "skip_duplicate_names": True,
            },
            format="json",
        )
        self.assertEqual(preview_resp.status_code, 200)
        data = preview_resp.json()
        self.assertEqual(data["stream_count"], 2)
        self.assertEqual(data["group_count"], 2)

        with mock.patch("apps.channels.tasks.bulk_create_channels_from_streams.delay") as mock_delay:
            mock_delay.return_value = mock.Mock(id="task-123")
            resp = self.client.post(
                "/api/channels/channels/auto-import/",
                {
                    "m3u_account_ids": [self.m3u.id],
                    "group_names": ["CANADA", "SPORT FR"],
                    "only_unassigned": True,
                    "hide_stale": True,
                    "skip_duplicate_names": True,
                    "enable_auto_sync": True,
                },
                format="json",
            )

        self.assertEqual(resp.status_code, 202)
        mock_delay.assert_called_once()
        dispatched_ids = mock_delay.call_args[0][0]
        self.assertEqual(set(dispatched_ids), {self.s1.id, self.s2.id})

        # Verify Auto Channel Sync was enabled on the matching provider groups
        self.assertTrue(
            ChannelGroupM3UAccount.objects.filter(
                m3u_account=self.m3u,
                channel_group=self.group_sports,
                enabled=True,
                auto_channel_sync=True,
            ).exists()
        )

        # Actually run the bulk task and verify provider categories are preserved
        with mock.patch("core.utils.send_websocket_update"):
            res = bulk_create_channels_from_streams.run(dispatched_ids, [self.profile.id], None)
        self.assertEqual(res["created_count"], 2)
        ch_sport = Channel.objects.get(name="FR | BEIN SPORT 1")
        ch_canada = Channel.objects.get(name="CA | TSN 1")
        self.assertEqual(ch_sport.channel_group_id, self.group_sports.id)
        self.assertEqual(ch_canada.channel_group_id, self.group_canada.id)

    def test_cleanup_duplicate_channels_keeps_one_merges_streams_and_preserves_dvr(self):
        ch1 = Channel.objects.create(
            channel_number=10,
            name="FR | BEIN SPORT 1",
            channel_group=self.group_sports,
        )
        ChannelStream.objects.create(channel=ch1, stream=self.s1, order=0)

        # Duplicate channel with same name & group, extra stream, and a DVR recording
        extra_stream = Stream.objects.create(
            name="FR | BEIN SPORT 1 BACKUP",
            m3u_account=self.m3u,
            channel_group=self.group_sports,
            stream_hash="h_backup",
        )
        ch2_dup = Channel.objects.create(
            channel_number=500,
            name="  fr | bein sport 1  ",
            channel_group=self.group_sports,
        )
        ChannelStream.objects.create(channel=ch2_dup, stream=extra_stream, order=0)
        now = timezone.now()
        rec = Recording.objects.create(
            channel=ch2_dup,
            start_time=now,
            end_time=now + timedelta(hours=1),
        )

        preview = self.client.post(
            "/api/channels/channels/cleanup-duplicates/preview/",
            {"match_mode": "name_group", "merge_streams": True},
            format="json",
        )
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.json()["channels_to_delete"], 1)
        self.assertEqual(preview.json()["channels_to_keep"], 1)

        res = self.client.post(
            "/api/channels/channels/cleanup-duplicates/",
            {"match_mode": "name_group", "merge_streams": True},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["deleted_count"], 1)
        self.assertEqual(res.json()["kept_groups"], 1)
        self.assertEqual(res.json()["merged_streams"], 1)

        # ch2_dup had DVR recording so it is preferred as keeper OR recording is reassigned;
        # either way, exactly 1 channel remains, recording survives, and both streams are linked!
        remaining = Channel.objects.filter(channel_group=self.group_sports)
        self.assertEqual(remaining.count(), 1)
        keeper = remaining.first()
        rec.refresh_from_db()
        self.assertEqual(rec.channel_id, keeper.id)
        self.assertEqual(
            set(keeper.streams.values_list("id", flat=True)),
            {self.s1.id, extra_stream.id},
        )
