"""Tests for Recording channel SET_NULL preservation and DVR Doctor scan/restore."""

import os
import tempfile
from datetime import datetime, timedelta, timezone as dt_tz
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.channels.dvr_split import run_dvr_doctor
from apps.channels.models import Channel, Recording


def _make_admin(username="doctor_admin"):
    User = get_user_model()
    user, _ = User.objects.get_or_create(
        username=username,
        defaults={"user_level": User.UserLevel.ADMIN},
    )
    user.set_password("pass")
    user.save()
    return user


class DVRDoctorAndCascadeProtectionTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.admin = _make_admin()
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)
        self.channel = Channel.objects.create(channel_number=946, name="FR | BEIN SPORT 1 HD")

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_channel_delete_preserves_recordings_with_channel_snapshot(self):
        now = timezone.now()
        rec = Recording.objects.create(
            channel=self.channel,
            start_time=now - timedelta(hours=3),
            end_time=now - timedelta(hours=1),
            custom_properties={
                "status": "completed",
                "file_path": "/data/recordings/koofr/TV_Shows/NFL/20261214_011500.mkv",
                "program": {"title": "NFL Game"},
            },
        )

        self.channel.delete()
        rec.refresh_from_db()
        self.assertIsNone(rec.channel_id)
        self.assertEqual(rec.custom_properties["channel_name"], "FR | BEIN SPORT 1 HD")
        self.assertEqual(rec.custom_properties["channel_number"], 946)

    def test_dvr_doctor_restores_orphaned_recordings_and_groups_derived_clips(self):
        show_dir = os.path.join(
            self.tmpdir.name,
            "TV_Shows",
            "Football américain  NFL  Green Bay Packers  Buffalo Bills",
        )
        os.makedirs(show_dir, exist_ok=True)
        primary_path = os.path.join(show_dir, "20261214_011500.mkv")
        q1_path = os.path.join(show_dir, "20261214_011500 (Q1).mkv")
        q2_path = os.path.join(show_dir, "20261214_011500 (Q2).mkv")
        for p, data in [(primary_path, b"MAIN" * 100), (q1_path, b"Q1"), (q2_path, b"Q2")]:
            with open(p, "wb") as fh:
                fh.write(data)

        # Also add an existing DB recording with a stale running job
        other_path = os.path.join(self.tmpdir.name, "TV_Shows", "NBA Extra", "20261214_114500.mkv")
        os.makedirs(os.path.dirname(other_path), exist_ok=True)
        with open(other_path, "wb") as fh:
            fh.write(b"NBA")
        existing = Recording.objects.create(
            channel=self.channel,
            start_time=datetime(2026, 12, 14, 11, 45, 0, tzinfo=dt_tz.utc),
            end_time=datetime(2026, 12, 14, 12, 30, 0, tzinfo=dt_tz.utc),
            custom_properties={
                "status": "completed",
                "file_path": other_path,
                "processing_job": {"status": "running", "percent": 70},
            },
        )

        with mock.patch(
            "apps.channels.dvr_split.is_recording_processing_active", return_value=False
        ), mock.patch(
            "apps.channels.dvr_split.probe_media_info",
            return_value={"duration": 10800.0, "fps": 25.0, "total_frames": 270000},
        ), mock.patch("core.utils.send_websocket_update"):
            preview = run_dvr_doctor(dry_run=True, scan_roots=[self.tmpdir.name])
            self.assertEqual(preview["restored_count"], 1)
            self.assertEqual(preview["restored_items"][0]["clips_count"], 2)
            self.assertEqual(preview["stale_jobs_cleared"], 1)

            res = run_dvr_doctor(dry_run=False, scan_roots=[self.tmpdir.name])

        self.assertEqual(res["restored_count"], 1)
        self.assertEqual(res["repaired_count"], 1)
        self.assertEqual(Recording.objects.count(), 2)

        restored = Recording.objects.exclude(id=existing.id).first()
        self.assertIsNotNone(restored)
        cp = restored.custom_properties
        self.assertEqual(cp["status"], "completed")
        self.assertEqual(cp["file_path"], primary_path)
        self.assertEqual(
            cp["program"]["title"],
            "Football américain — NFL — Green Bay Packers — Buffalo Bills",
        )
        self.assertEqual([c["label"] for c in cp["derived_clips"]], ["Q1", "Q2"])

        existing.refresh_from_db()
        self.assertEqual(existing.custom_properties["processing_job"]["status"], "error")
        self.assertEqual(
            existing.custom_properties["processing_job"]["reason"],
            "stale_job_recovered",
        )

    def test_dvr_doctor_api_endpoints_require_manage_access_and_return_json(self):
        with mock.patch("apps.channels.dvr_split.run_dvr_doctor", return_value={"restored_count": 3}) as mock_doc:
            resp = self.client.post("/api/channels/recordings/doctor/preview/", {}, format="json")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json()["restored_count"], 3)
            mock_doc.assert_called_once_with(dry_run=True, cleanup_missing_db=False)
