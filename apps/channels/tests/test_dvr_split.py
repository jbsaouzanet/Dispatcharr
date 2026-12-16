"""Tests for non-destructive DVR commercial removal, auto-quarter splitting, and progress."""

import os
import tempfile
from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.channels import api_views
from apps.channels.dvr_split import (
    build_split_plan,
    clips_dir_for_recording,
    compute_keep_intervals,
    detect_period_boundaries,
    parse_comskip_progress_line,
    parse_edl_file,
    process_recording_media,
    slice_intervals_by_boundaries,
)
from apps.channels.models import Channel, Recording
from apps.channels.serializers import RecordingSerializer


def _make_user(username="split_admin", user_level=None):
    User = get_user_model()
    if user_level is None:
        user_level = User.UserLevel.ADMIN
    user, _ = User.objects.get_or_create(
        username=username,
        defaults={"user_level": user_level},
    )
    user.set_password("pass")
    user.save()
    return user


class ComskipProgressParserTests(TestCase):
    def test_parses_percentage_from_comskip_line(self):
        line = " 0:00:46 - 1399 frames in 1.00 sec(1399.00 fps), 1.00 sec(1399.00 fps), 77%"
        self.assertEqual(parse_comskip_progress_line(line), 77.0)

    def test_falls_back_to_frames_then_timestamp(self):
        self.assertAlmostEqual(
            parse_comskip_progress_line("Processed 500 frames", total_frames=1000),
            50.0,
        )
        self.assertAlmostEqual(
            parse_comskip_progress_line("Time 0:15:00", duration=3600.0),
            25.0,
        )
        self.assertIsNone(parse_comskip_progress_line("Setting ini file"))


class QuarterDetectionAndSlicingTests(TestCase):
    def test_detects_quarters_using_ads_and_longest_halftime_break(self):
        # Simulate a 2h20m (8400s) basketball broadcast with 4 quarters + halftime + ad breaks:
        # Q1 content: 0..1500 (1500s) -> ad 1500..1680 (180s)
        # Q2 content: 1680..3200 (1520s) -> HALFTIME ad 3200..4100 (900s)
        # Q3 content: 4100..5650 (1550s) -> ad 5650..5830 (180s)
        # Q4 content: 5830..7400 (1570s)
        duration = 7400.0
        commercials = [
            (1500.0, 1680.0),
            (3200.0, 4100.0),
            (5650.0, 5830.0),
        ]
        keep = compute_keep_intervals(duration, commercials)
        self.assertEqual(
            keep,
            [(0.0, 1500.0), (1680.0, 3200.0), (4100.0, 5650.0), (5830.0, 7400.0)],
        )

        specs, breaks = build_split_plan(
            duration=duration,
            keep_intervals=keep,
            split_mode="quarters",
            remove_ads=True,
        )
        self.assertEqual([s["label"] for s in specs], ["Q1", "Q2", "Q3", "Q4"])
        self.assertEqual(specs[0]["intervals"], [(0.0, 1500.0)])
        self.assertEqual(specs[1]["intervals"], [(1680.0, 3200.0)])
        self.assertEqual(specs[2]["intervals"], [(4100.0, 5650.0)])
        self.assertEqual(specs[3]["intervals"], [(5830.0, 7400.0)])
        self.assertEqual(breaks[0]["source"], "comskip_break")
        self.assertEqual(breaks[1]["source"], "comskip_halftime")
        self.assertEqual(breaks[2]["source"], "comskip_break")

    def test_halves_mode_detects_halftime(self):
        duration = 7400.0
        commercials = [(1500.0, 1680.0), (3200.0, 4100.0), (5650.0, 5830.0)]
        keep = compute_keep_intervals(duration, commercials)
        specs, breaks = build_split_plan(
            duration=duration,
            keep_intervals=keep,
            split_mode="halves",
            remove_ads=True,
        )
        self.assertEqual([s["label"] for s in specs], ["1st Half", "2nd Half"])
        self.assertEqual(specs[0]["intervals"], [(0.0, 1500.0), (1680.0, 3200.0)])
        self.assertEqual(specs[1]["intervals"], [(4100.0, 5650.0), (5830.0, 7400.0)])
        self.assertEqual(breaks[0]["source"], "comskip_halftime")

    def test_quarters_uses_av_fallback_when_comskip_has_no_q1_break(self):
        duration = 7200.0
        # Only halftime break detected by comskip; no Q1 or Q3 ad break
        commercials = [(3300.0, 3900.0)]
        keep = compute_keep_intervals(duration, commercials)
        probe_calls = []

        def fake_av_probe(file_path, win_s, win_e, target_raw):
            probe_calls.append((win_s, win_e, target_raw))
            return target_raw + 30.0

        boundaries, meta = detect_period_boundaries(
            duration=duration,
            keep_intervals=keep,
            split_mode="quarters",
            remove_ads=True,
            file_path="/tmp/fake.mkv",
            av_probe_fn=fake_av_probe,
        )
        self.assertEqual(len(boundaries), 3)
        self.assertEqual(len(probe_calls), 2)
        self.assertEqual(meta[0]["source"], "audio_black_detect")
        self.assertEqual(meta[1]["source"], "comskip_halftime")
        self.assertEqual(meta[2]["source"], "audio_black_detect")

    def test_duration_and_parts_and_no_ads_full_copy(self):
        keep = [(0.0, 1800.0), (1900.0, 3700.0)]  # 3600s of content
        specs, _ = build_split_plan(
            duration=3700.0,
            keep_intervals=keep,
            split_mode="duration",
            remove_ads=True,
            keep_no_ads_full=True,
            part_minutes=30,
        )
        self.assertEqual([s["label"] for s in specs], ["No Ads", "Part 1", "Part 2"])
        self.assertEqual(specs[1]["intervals"], [(0.0, 1800.0)])
        self.assertEqual(specs[2]["intervals"], [(1900.0, 3700.0)])

        buckets = slice_intervals_by_boundaries(
            [(0.0, 1000.0), (1200.0, 2200.0)], [1500.0], timeline_is_concatenated=True
        )
        self.assertEqual(buckets[0], [(0.0, 1000.0), (1200.0, 1700.0)])
        self.assertEqual(buckets[1], [(1700.0, 2200.0)])

    def test_parse_edl_merges_adjacent_breaks(self):
        with tempfile.NamedTemporaryFile("w", suffix=".edl", delete=False) as tf:
            tf.write("10.0 20.0 3\n20.1 35.0 3\n100.0 150.0 3\n")
            path = tf.name
        try:
            self.assertEqual(parse_edl_file(path, 200.0), [(10.0, 35.0), (100.0, 150.0)])
        finally:
            os.remove(path)


class NonDestructiveProcessAndAPITests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.channel = Channel.objects.create(channel_number=10, name="Sports HD")
        self.orig_path = os.path.join(self.tmpdir.name, "match.mkv")
        with open(self.orig_path, "wb") as fh:
            fh.write(b"ORIGINAL_LONG_RECORDING_BYTES")

        now = timezone.now()
        self.recording = Recording.objects.create(
            channel=self.channel,
            start_time=now - timedelta(hours=2),
            end_time=now - timedelta(minutes=5),
            custom_properties={
                "status": "completed",
                "file_path": self.orig_path,
                "file_name": "match.mkv",
                "file_url": "/api/channels/recordings/1/file/",
                "program": {"title": "NBA Game"},
            },
        )
        self.admin = _make_user()

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_process_recording_preserves_original_and_emits_progress(self):
        ws_events = []

        def fake_ws(group, method, payload):
            ws_events.append(payload)

        def fake_comskip(cmd, total_frames=0, duration=0.0, on_progress=None, cancel_check=None):
            if on_progress:
                on_progress(25.0)
                on_progress(75.0)
                on_progress(100.0)
            out_dir = cmd[cmd.index("--output") + 1]
            edl = os.path.join(out_dir, "match.edl")
            with open(edl, "w") as f:
                f.write("1500.0 1680.0 3\n3200.0 4100.0 3\n5650.0 5830.0 3\n")
            return mock.Mock(returncode=0, stdout="", stderr="")

        def fake_render(source_path, intervals, output_path, workdir, on_fraction=None, cancel_check=None):
            if on_fraction:
                on_fraction(0.5)
                on_fraction(1.0)
            os.makedirs(os.path.dirname(output_path), exist_ok=True)
            with open(output_path, "wb") as f:
                f.write(b"CLIP_DATA")
            return True

        with mock.patch("apps.channels.dvr_split.shutil.which", return_value="/usr/local/bin/comskip"), \
             mock.patch("apps.channels.dvr_split.probe_media_info", return_value={"duration": 7400.0, "fps": 30.0, "total_frames": 222000}), \
             mock.patch("apps.channels.dvr_split.run_comskip_with_progress", side_effect=fake_comskip), \
             mock.patch("apps.channels.dvr_split._render_clip_from_intervals", side_effect=fake_render), \
             mock.patch("core.utils.send_websocket_update", side_effect=fake_ws), \
             mock.patch("apps.channels.dvr_split._acquire_recording_process_lock", return_value=(None, None)):
            result = process_recording_media(
                self.recording.id,
                remove_ads=True,
                split_mode="quarters",
            )

        self.assertEqual(result, "ok")
        # Original file is untouched!
        with open(self.orig_path, "rb") as fh:
            self.assertEqual(fh.read(), b"ORIGINAL_LONG_RECORDING_BYTES")

        self.recording.refresh_from_db()
        cp = self.recording.custom_properties
        self.assertEqual(cp["file_path"], self.orig_path)
        self.assertEqual(len(cp["derived_clips"]), 4)
        self.assertEqual([c["label"] for c in cp["derived_clips"]], ["Q1", "Q2", "Q3", "Q4"])
        for clip in cp["derived_clips"]:
            self.assertEqual(os.path.dirname(clip["file_path"]), self.tmpdir.name)
            self.assertTrue(os.path.exists(clip["file_path"]))
        self.assertEqual(cp["processing_job"]["status"], "completed")
        self.assertEqual(cp["processing_job"]["percent"], 100)

        progress_events = [e for e in ws_events if e.get("status") == "progress"]
        self.assertTrue(any(0 < e["percent"] < 100 for e in progress_events))
        self.assertTrue(any(e.get("status") == "completed" for e in ws_events))

    def test_serializer_protects_server_owned_clip_fields(self):
        now = timezone.now()
        future_rec = Recording.objects.create(
            channel=self.channel,
            start_time=now + timedelta(minutes=10),
            end_time=now + timedelta(hours=2),
            custom_properties={"program": {"title": "Future"}},
        )
        serializer = RecordingSerializer(
            instance=future_rec,
            data={
                "custom_properties": {
                    "program": {"title": "Future"},
                    "derived_clips": [{"file_path": "/etc/passwd"}],
                    "processing_job": {"status": "running"},
                    "detected_breaks": [{"label": "fake"}],
                    "note": "ok",
                }
            },
            partial=True,
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        cleaned = serializer.validated_data["custom_properties"]
        self.assertNotIn("derived_clips", cleaned)
        self.assertNotIn("processing_job", cleaned)
        self.assertNotIn("detected_breaks", cleaned)
        self.assertEqual(cleaned["note"], "ok")

    def test_legacy_comskip_task_is_non_destructive_and_emits_progress(self):
        from apps.channels.tasks import comskip_process_recording

        ws_events = []

        def fake_ws(group, method, payload):
            ws_events.append(payload)

        def fake_comskip(cmd, total_frames=0, duration=0.0, on_progress=None, cancel_check=None):
            if on_progress:
                on_progress(50.0)
            out_dir = cmd[cmd.index("--output") + 1]
            with open(os.path.join(out_dir, "match.edl"), "w") as f:
                f.write("100.0 160.0 3\n")
            return mock.Mock(returncode=0, stdout="", stderr="")

        def fake_render(source_path, intervals, output_path, workdir, on_fraction=None, cancel_check=None):
            if on_fraction:
                on_fraction(1.0)
            os.makedirs(os.path.dirname(output_path), exist_ok=True)
            with open(output_path, "wb") as f:
                f.write(b"NO_ADS_COPY")
            return True

        with mock.patch("apps.channels.dvr_split.shutil.which", return_value="/usr/local/bin/comskip"), \
             mock.patch("apps.channels.dvr_split.probe_media_info", return_value={"duration": 600.0, "fps": 30.0, "total_frames": 18000}), \
             mock.patch("apps.channels.dvr_split.run_comskip_with_progress", side_effect=fake_comskip), \
             mock.patch("apps.channels.dvr_split._render_clip_from_intervals", side_effect=fake_render), \
             mock.patch("core.utils.send_websocket_update", side_effect=fake_ws), \
             mock.patch("apps.channels.dvr_split._acquire_recording_process_lock", return_value=(None, None)):
            res = comskip_process_recording(self.recording.id)

        self.assertEqual(res, "ok")
        with open(self.orig_path, "rb") as fh:
            self.assertEqual(fh.read(), b"ORIGINAL_LONG_RECORDING_BYTES")

        self.recording.refresh_from_db()
        cp = self.recording.custom_properties
        self.assertEqual(cp["file_path"], self.orig_path)
        self.assertEqual(len(cp["derived_clips"]), 1)
        self.assertEqual(cp["derived_clips"][0]["label"], "No Ads")
        self.assertTrue(
            any(
                e.get("type") == "comskip_status"
                and e.get("status") == "progress"
                and 0 < e.get("percent", 0) < 100
                for e in ws_events
            )
        )

    def test_delete_original_removes_source_only_after_100_percent_verification(self):
        ws_events = []

        def fake_ws(group, method, payload):
            ws_events.append(payload)

        def fake_comskip(cmd, total_frames=0, duration=0.0, on_progress=None, cancel_check=None):
            if on_progress:
                on_progress(100.0)
            out_dir = cmd[cmd.index("--output") + 1]
            with open(os.path.join(out_dir, "match.edl"), "w") as f:
                f.write("1500.0 1680.0 3\n3200.0 4100.0 3\n5650.0 5830.0 3\n")
            return mock.Mock(returncode=0, stdout="", stderr="")

        def fake_render(source_path, intervals, output_path, workdir, on_fraction=None, cancel_check=None):
            if on_fraction:
                on_fraction(1.0)
            os.makedirs(os.path.dirname(output_path), exist_ok=True)
            with open(output_path, "wb") as f:
                f.write(b"CLIP_DATA")
            return True

        with mock.patch("apps.channels.dvr_split.shutil.which", return_value="/usr/local/bin/comskip"), \
             mock.patch("apps.channels.dvr_split.probe_media_info", return_value={"duration": 7400.0, "fps": 30.0, "total_frames": 222000}), \
             mock.patch("apps.channels.dvr_split.run_comskip_with_progress", side_effect=fake_comskip), \
             mock.patch("apps.channels.dvr_split._render_clip_from_intervals", side_effect=fake_render), \
             mock.patch("core.utils.send_websocket_update", side_effect=fake_ws), \
             mock.patch("apps.channels.dvr_split._acquire_recording_process_lock", return_value=(None, None)):
            result = process_recording_media(
                self.recording.id,
                remove_ads=True,
                split_mode="quarters",
                delete_original=True,
            )

        self.assertEqual(result, "ok")
        self.assertFalse(os.path.exists(self.orig_path))
        self.recording.refresh_from_db()
        cp = self.recording.custom_properties
        self.assertTrue(cp["original_deleted"])
        self.assertNotIn("file_path", cp)
        self.assertNotIn("file_url", cp)
        self.assertEqual(len(cp["derived_clips"]), 4)
        for clip in cp["derived_clips"]:
            self.assertTrue(os.path.exists(clip["file_path"]))
        self.assertTrue(
            any(e.get("status") == "completed" and e.get("original_deleted") is True for e in ws_events)
        )

    def test_delete_original_keeps_source_if_clip_rendering_fails(self):
        def fake_render_fail(source_path, intervals, output_path, workdir, on_fraction=None, cancel_check=None):
            return False

        with mock.patch("apps.channels.dvr_split.probe_media_info", return_value={"duration": 3600.0, "fps": 30.0, "total_frames": 108000}), \
             mock.patch("apps.channels.dvr_split._render_clip_from_intervals", side_effect=fake_render_fail), \
             mock.patch("apps.channels.dvr_split._acquire_recording_process_lock", return_value=(None, None)):
            result = process_recording_media(
                self.recording.id,
                remove_ads=False,
                split_mode="parts",
                part_count=2,
                delete_original=True,
            )

        self.assertTrue(result.startswith("error:"))
        self.assertTrue(os.path.exists(self.orig_path))
        self.recording.refresh_from_db()
        self.assertFalse(self.recording.custom_properties.get("original_deleted", False))

    def test_api_process_clip_stream_delete_clip_and_destroy_cleanup(self):
        client = APIClient()
        client.force_authenticate(user=self.admin)

        def _fake_resolve(path):
            if path and os.path.abspath(path).startswith(os.path.abspath(self.tmpdir.name)):
                return os.path.abspath(path)
            return None

        with mock.patch.object(api_views, "_resolve_recording_storage_path", side_effect=_fake_resolve), \
             mock.patch("apps.channels.tasks.process_recording_media_task.delay") as mock_delay:
            resp = client.post(
                f"/api/channels/recordings/{self.recording.id}/process/",
                {"split_mode": "quarters", "remove_ads": True},
                format="json",
            )
            self.assertEqual(resp.status_code, 202, resp.content)
            mock_delay.assert_called_once()

            # Invalid split mode
            bad = client.post(
                f"/api/channels/recordings/{self.recording.id}/process/",
                {"split_mode": "bogus"},
                format="json",
            )
            self.assertEqual(bad.status_code, 400)

        # Populate a derived clip visibly beside orig_path and test Range streaming + delete_clip
        cdir = clips_dir_for_recording(self.orig_path, self.recording.id)
        os.makedirs(cdir, exist_ok=True)
        clip_path = os.path.join(self.tmpdir.name, "match (Q1).mkv")
        with open(clip_path, "wb") as f:
            f.write(b"0123456789ABCDEF")
        cp = self.recording.custom_properties
        cp["derived_clips"] = [
            {
                "id": "q1id",
                "label": "Q1",
                "kind": "quarter",
                "file_path": clip_path,
                "file_name": "match (Q1).mkv",
                "file_url": f"/api/channels/recordings/{self.recording.id}/clips/q1id/file/",
            }
        ]
        self.recording.custom_properties = cp
        self.recording.save()

        with mock.patch.object(api_views, "_resolve_recording_storage_path", side_effect=_fake_resolve), \
             mock.patch("apps.channels.api_views.network_access_allowed", return_value=True):
            stream_resp = client.get(
                f"/api/channels/recordings/{self.recording.id}/clips/q1id/file/",
                HTTP_RANGE="bytes=0-3",
            )
            self.assertEqual(stream_resp.status_code, 206)
            self.assertEqual(b"".join(stream_resp.streaming_content), b"0123")

            del_clip = client.delete(
                f"/api/channels/recordings/{self.recording.id}/clips/q1id/"
            )
            self.assertEqual(del_clip.status_code, 200)
            self.assertFalse(os.path.exists(clip_path))
            # Original long recording still intact
            self.assertTrue(os.path.exists(self.orig_path))

            # Re-add a visible clip and test full Recording destroy cleans up both visible clip & hidden clips_dir
            clip2_path = os.path.join(self.tmpdir.name, "match (Q2).mkv")
            with open(clip2_path, "wb") as f:
                f.write(b"CLIP2")
            cp2 = self.recording.custom_properties
            cp2["derived_clips"] = [
                {
                    "id": "q2id",
                    "label": "Q2",
                    "kind": "quarter",
                    "file_path": clip2_path,
                    "file_name": "match (Q2).mkv",
                }
            ]
            self.recording.custom_properties = cp2
            self.recording.save()

            del_rec = client.delete(f"/api/channels/recordings/{self.recording.id}/")
            self.assertEqual(del_rec.status_code, 204)
            # Background cleanup thread removes files
            import time
            for _ in range(30):
                if (
                    not os.path.exists(cdir)
                    and not os.path.exists(clip2_path)
                    and not os.path.exists(self.orig_path)
                ):
                    break
                time.sleep(0.05)
            self.assertFalse(os.path.exists(cdir))
            self.assertFalse(os.path.exists(clip2_path))
            self.assertFalse(os.path.exists(self.orig_path))

    def test_run_ffmpeg_with_progress_drains_large_stderr_without_deadlock(self):
        import sys
        from apps.channels.dvr_split import run_ffmpeg_with_progress

        # Spawn a tiny python child pretending to be ffmpeg: write >250 KB to stderr
        # (exceeding the 64 KB OS pipe buffer) while emitting -progress lines on stdout.
        script = (
            "import sys\n"
            "for i in range(4000):\n"
            "    sys.stderr.write(f'Non-monotonic DTS warning line {i:04d} padding padding padding\\n')\n"
            "sys.stderr.flush()\n"
            "sys.stdout.write('out_time_us=5000000\\n')\n"
            "sys.stdout.write('progress=end\\n')\n"
            "sys.stdout.flush()\n"
        )
        seen = []
        import subprocess as real_subprocess

        real_proc = real_subprocess.Popen(
            [sys.executable, "-c", script],
            stdout=real_subprocess.PIPE,
            stderr=real_subprocess.PIPE,
            text=True,
            errors="replace",
            bufsize=1,
        )
        with mock.patch("apps.channels.dvr_split.subprocess.Popen", return_value=real_proc):
            res = run_ffmpeg_with_progress(
                ["ffmpeg", "-y", "-i", "in.mkv", "out.mkv"],
                expected_duration=10.0,
                on_progress=seen.append,
            )

        self.assertEqual(res.returncode, 0)
        self.assertIn(1.0, seen)
        self.assertIn("Non-monotonic DTS warning line 3999", res.stderr)

    def test_is_recording_processing_active_recovers_stale_running_without_redis_lock(self):
        from apps.channels.dvr_split import is_recording_processing_active

        cp = {"processing_job": {"status": "running", "percent": 70}}
        fake_redis = mock.Mock()
        fake_redis.exists.return_value = 0
        with mock.patch("core.utils.RedisClient.get_client", return_value=fake_redis):
            self.assertFalse(is_recording_processing_active(self.recording.id, cp))

        fake_redis.exists.return_value = 1
        with mock.patch("core.utils.RedisClient.get_client", return_value=fake_redis):
            self.assertTrue(is_recording_processing_active(self.recording.id, cp))
