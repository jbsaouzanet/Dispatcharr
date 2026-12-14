import io
import os
from datetime import timedelta
from types import SimpleNamespace
from unittest import mock

from django.core.management import CommandError, call_command
from django.test import TestCase
from django.utils import timezone

from apps.channels.models import Channel, Recording
from apps.downloads import tasks
from apps.downloads.models import VodDownload
from apps.downloads.tests.test_tasks import RootMixin
from core.models import CoreSettings


class OffloadMixin(RootMixin):
    """Temporary downloads and recordings roots, with the Koofr folders mounted."""

    def setUp(self):
        super().setUp()
        self.downloads = self.root / "downloads"
        self.recordings = self.root / "recordings"
        for area in (self.downloads, self.recordings):
            (area / "koofr").mkdir(parents=True)
            (area / "koofr" / ".dispatcharr").touch()
        env = mock.patch.dict(
            os.environ,
            {
                "DISPATCHARR_DOWNLOADS_DIR": str(self.downloads),
                "DISPATCHARR_RECORDINGS_DIR": str(self.recordings),
            },
        )
        env.start()
        self.addCleanup(env.stop)

    def listed(self):
        out = io.StringIO()
        call_command("koofr_offload", "list", stdout=out)
        return out.getvalue().splitlines()

    def moved(self, kind, pk):
        call_command("koofr_offload", "moved", kind, str(pk), stdout=io.StringIO())

    def download(self, status="done", path="Films/Film.mkv"):
        return VodDownload.objects.create(
            content_type="movie",
            content_uuid="00000000-0000-0000-0000-%012d" % VodDownload.objects.count(),
            title="Film",
            status=status,
            relative_path=path,
        )

    def recording(self, ended_minutes_ago=60, **props):
        end = timezone.now() - timedelta(minutes=ended_minutes_ago)
        cp = {
            "status": "completed",
            "remux_success": True,
            "file_path": str(self.recordings / "TV_Shows" / "Match" / "a.mkv"),
        }
        cp.update(props)
        return Recording.objects.create(
            channel=Channel.objects.create(name="Sport"),
            start_time=end - timedelta(hours=1),
            end_time=end,
            custom_properties=cp,
        )


class ListTests(OffloadMixin, TestCase):
    def test_finished_videos_are_listed(self):
        row = self.download()
        rec = self.recording()
        self.assertEqual(
            sorted(self.listed()),
            [
                f"OFFLOAD\tdownload\t{row.id}\tFilms/Film.mkv",
                f"OFFLOAD\trecording\t{rec.id}\tTV_Shows/Match/a.mkv",
            ],
        )

    def test_unfinished_or_already_moved_videos_are_not_listed(self):
        self.download(status="downloading")
        self.download(status="failed", path="Films/B.mkv")
        self.download(path="koofr/Films/C.mkv")
        self.recording(status="recording")
        self.recording(remux_success=False)
        self.recording(ended_minutes_ago=2)
        self.recording(processing_job={"status": "running"})
        self.recording(file_path=str(self.recordings / "koofr" / "TV_Shows" / "b.mkv"))
        self.recording(file_path="/etc/passwd")
        self.assertEqual(self.listed(), [])

    def test_derived_clips_are_listed_when_not_in_koofr(self):
        rec = self.recording(
            file_path=str(self.recordings / "koofr" / "TV_Shows" / "Match" / "a.mkv"),
            derived_clips=[
                {
                    "id": "q1",
                    "file_path": str(self.recordings / "TV_Shows" / "Match" / "a (Q1).mkv"),
                },
                {
                    "id": "q2",
                    "file_path": str(self.recordings / "koofr" / "TV_Shows" / "Match" / "a (Q2).mkv"),
                },
            ],
        )
        self.assertEqual(
            self.listed(),
            [f"OFFLOAD\tclip\t{rec.id}:q1\tTV_Shows/Match/a (Q1).mkv"],
        )

    def test_recording_waits_for_commercial_removal(self):
        CoreSettings.objects.update_or_create(
            key="dvr_settings",
            defaults={"name": "DVR Settings", "value": {"comskip_enabled": True}},
        )
        self.recording()
        done = self.recording(comskip={"status": "completed"})
        self.assertEqual(
            self.listed(), [f"OFFLOAD\trecording\t{done.id}\tTV_Shows/Match/a.mkv"]
        )

    def test_nothing_is_listed_without_the_koofr_folders(self):
        self.download()
        self.recording()
        (self.downloads / "koofr" / ".dispatcharr").unlink()
        (self.recordings / "koofr" / ".dispatcharr").unlink()
        self.assertEqual(self.listed(), [])


class MovedTests(OffloadMixin, TestCase):
    def put(self, area, rel):
        target = area / "koofr" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"video")
        return target

    def test_download_points_to_the_koofr_file(self):
        row = self.download()
        self.put(self.downloads, "Films/Film.mkv")
        self.moved("download", row.id)
        row.refresh_from_db()
        self.assertEqual(row.relative_path, "koofr/Films/Film.mkv")

    def test_recording_points_to_the_koofr_file(self):
        rec = self.recording()
        target = self.put(self.recordings, "TV_Shows/Match/a.mkv")
        self.moved("recording", rec.id)
        rec.refresh_from_db()
        self.assertEqual(rec.custom_properties["file_path"], str(target))
        self.assertEqual(rec.custom_properties["status"], "completed")

    def test_clip_points_to_the_koofr_file(self):
        rec = self.recording(
            derived_clips=[
                {
                    "id": "q1",
                    "label": "Q1",
                    "file_path": str(self.recordings / "TV_Shows" / "Match" / "a (Q1).mkv"),
                }
            ]
        )
        target = self.put(self.recordings, "TV_Shows/Match/a (Q1).mkv")
        self.moved("clip", f"{rec.id}:q1")
        rec.refresh_from_db()
        self.assertEqual(rec.custom_properties["derived_clips"][0]["file_path"], str(target))

    def test_path_is_kept_when_the_koofr_file_is_missing(self):
        row = self.download()
        rec = self.recording()
        for kind, pk in (("download", row.id), ("recording", rec.id)):
            with self.assertRaises(CommandError):
                self.moved(kind, pk)
        row.refresh_from_db()
        rec.refresh_from_db()
        self.assertEqual(row.relative_path, "Films/Film.mkv")
        self.assertNotIn("koofr", rec.custom_properties["file_path"])


class NameReuseTests(OffloadMixin, TestCase):
    def test_new_download_does_not_take_the_name_of_a_moved_one(self):
        self.download(path="koofr/Films/Film (2020).mkv")
        row = self.download(status="queued", path="")
        movie = SimpleNamespace(name="Film", year=2020)
        self.assertNotEqual(
            tasks._assign_path(row, movie, "mkv"), "Films/Film (2020).mkv"
        )
