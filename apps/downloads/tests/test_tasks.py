import logging
import os
import tempfile
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from django.db import OperationalError
from django.test import TestCase

from apps.downloads import tasks
from apps.downloads.engine import DownloadCancelled, DownloadError
from apps.downloads.models import VodDownload
from apps.m3u.connection_pool import profile_connections_key, reserve_profile_slot
from apps.m3u.models import M3UAccount
from apps.vod.models import M3UMovieRelation, Movie
from core.utils import RedisClient

URL = "http://provider/movie/u/p/42.mkv"


class RootMixin:
    def setUp(self):
        super().setUp()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = mock.patch.dict(
            os.environ, {"DISPATCHARR_DOWNLOADS_DIR": str(self.root)}
        )
        env.start()
        self.addCleanup(env.stop)


def writes(data=b"video"):
    def fake_fetch(url, headers, part_path, on_progress, **kwargs):
        part_path.parent.mkdir(parents=True, exist_ok=True)
        part_path.write_bytes(data)
        on_progress(len(data), len(data))
        return len(data)

    return fake_fetch


def raises(error):
    def fake_fetch(url, headers, part_path, on_progress, **kwargs):
        part_path.parent.mkdir(parents=True, exist_ok=True)
        part_path.write_bytes(b"half")
        raise error

    return fake_fetch


class RunDownloadTests(RootMixin, TestCase):
    def setUp(self):
        super().setUp()
        relation = SimpleNamespace(
            stream_id="42",
            container_extension="mkv",
            get_stream_url=lambda profile: URL,
        )
        content = SimpleNamespace(
            name="Dune",
            year=2021,
            m3u_relations=mock.Mock(filter=mock.Mock(return_value=[relation])),
        )
        self.profile = SimpleNamespace(id=7)
        self.selected = {
            "content_obj": content,
            "m3u_account": SimpleNamespace(
                id=3, get_user_agent_string=lambda: "agent"
            ),
            "m3u_profile": self.profile,
            "final_stream_url": URL,
        }
        self.select = self.patch("_select_vod_stream", return_value=self.selected)
        self.reserve = self.patch(
            "reserve_profile_slot", return_value=(True, 1, None)
        )
        self.release = self.patch("release_profile_slot")
        self.fetch = self.patch("fetch", side_effect=writes())
        self.enqueue = self.patch("enqueue")
        self.row = VodDownload.objects.create(
            content_type="movie", content_uuid=uuid.uuid4(), title="Dune (2021)"
        )
        self.final = self.root / "Films" / "Dune (2021).mkv"
        self.part = self.root / "Films" / "Dune (2021).mkv.part"

    def patch(self, name, **kwargs):
        patcher = mock.patch.object(tasks, name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def run_task(self):
        tasks.run_download(self.row.id)
        self.row.refresh_from_db()

    def test_success_renames_part_and_marks_done(self):
        self.run_task()
        self.assertEqual(self.row.status, "done")
        self.assertEqual(self.row.relative_path, "Films/Dune (2021).mkv")
        self.assertEqual(self.final.read_bytes(), b"video")
        self.assertFalse(self.part.exists())
        self.assertEqual((self.row.bytes_done, self.row.bytes_total), (5, 5))
        self.release.assert_called_once()

    def test_existing_unrelated_file_is_not_overwritten(self):
        self.final.parent.mkdir(parents=True)
        self.final.write_bytes(b"mine")
        self.run_task()
        self.assertEqual(self.final.read_bytes(), b"mine")
        self.assertEqual(self.row.relative_path, "Films/Dune (2021) (2).mkv")

    def test_waits_for_a_free_slot_without_requeueing(self):
        # Waiting in place keeps the queue order and does not spam the logs.
        self.reserve.side_effect = [(False, 1, "profile_full")] * 2 + [(True, 1, None)]
        seen = []

        def nap(seconds):
            self.row.refresh_from_db()
            seen.append((seconds, self.row.status, self.row.error))

        with mock.patch.object(tasks, "_has_source", return_value=True):
            with mock.patch.object(tasks.time, "sleep", side_effect=nap):
                self.run_task()
        waiting = (30, "queued", "En attente d'une connexion libre")
        self.assertEqual(seen, [waiting, waiting])
        self.assertEqual((self.row.status, self.row.error), ("done", ""))
        self.enqueue.assert_not_called()

    def test_cancel_while_waiting_for_a_slot(self):
        self.reserve.return_value = (False, 1, "profile_full")

        def cancel(seconds):
            VodDownload.objects.filter(id=self.row.id).update(status="cancelled")

        with mock.patch.object(tasks, "_has_source", return_value=True):
            with mock.patch.object(tasks.time, "sleep", side_effect=cancel):
                self.run_task()
        self.assertEqual(self.row.status, "cancelled")
        self.fetch.assert_not_called()
        self.release.assert_not_called()

    def test_resume_gives_the_engine_the_known_size(self):
        VodDownload.objects.filter(id=self.row.id).update(
            source_key="3:42", relative_path="Films/Dune (2021).mkv", bytes_total=9
        )
        self.run_task()
        self.assertEqual(self.fetch.call_args.kwargs["expected_total"], 9)

    def test_database_error_while_recording_a_failure_does_not_strand_the_row(self):
        self.fetch.side_effect = raises(DownloadError("coupure", True))
        real_update = tasks._update
        failures = []

        def flaky(download_id, **fields):
            if "attempts" in fields and not failures:
                failures.append(1)
                raise OperationalError("server closed the connection")
            return real_update(download_id, **fields)

        with mock.patch.object(tasks, "_update", side_effect=flaky):
            with mock.patch.object(tasks.time, "sleep"):
                self.run_task()
        self.assertEqual(self.row.status, "queued")
        self.enqueue.assert_called_once()

    def test_content_gone_fails(self):
        self.select.return_value = None
        self.run_task()
        self.assertEqual(self.row.status, "failed")
        self.assertEqual(self.row.error, "Contenu introuvable chez le fournisseur")
        self.enqueue.assert_not_called()

    def test_slot_released_on_every_failure(self):
        for error in (
            DownloadError("x", False),
            DownloadCancelled(),
            RuntimeError(URL),
        ):
            with self.subTest(error=type(error).__name__):
                self.release.reset_mock()
                self.fetch.side_effect = raises(error)
                VodDownload.objects.filter(id=self.row.id).update(status="queued")
                self.run_task()
                self.release.assert_called_once_with(7, mock.ANY)
                self.assertNotIn("provider", self.row.error)

    def test_cancel_during_transfer_removes_part(self):
        def cancelled_midway(url, headers, part_path, on_progress, **kwargs):
            part_path.parent.mkdir(parents=True, exist_ok=True)
            part_path.write_bytes(b"half")
            VodDownload.objects.filter(id=self.row.id).update(status="cancelled")
            self.assertFalse(on_progress(4, 10))
            raise DownloadCancelled()

        self.fetch.side_effect = cancelled_midway
        self.run_task()
        self.assertEqual(self.row.status, "cancelled")
        self.assertFalse(self.part.exists())

    def test_gives_up_after_repeated_failures_without_progress(self):
        def no_data(url, headers, part_path, on_progress, **kwargs):
            raise DownloadError("coupure", True)

        self.fetch.side_effect = no_data
        for _ in range(9):
            self.run_task()
            self.assertEqual(self.row.status, "queued")
        self.run_task()
        self.assertEqual(self.row.status, "failed")
        # The pause grows, so a long outage does not use up every attempt.
        self.assertEqual(
            [c.kwargs["countdown"] for c in self.enqueue.call_args_list],
            [60, 120, 240, 480, 960, 1800, 1800, 1800, 1800],
        )

    def test_attempts_reset_when_the_file_grew(self):
        def advances(url, headers, part_path, on_progress, **kwargs):
            part_path.parent.mkdir(parents=True, exist_ok=True)
            with open(part_path, "ab") as handle:
                handle.write(b"more")
            raise DownloadError("coupure", True)

        self.fetch.side_effect = advances
        for _ in range(15):
            self.run_task()
        self.assertEqual(self.row.status, "queued")
        self.assertEqual(self.row.attempts, 1)
        self.assertTrue(self.part.exists())

    def test_source_change_discards_part(self):
        self.part.parent.mkdir(parents=True)
        self.part.write_bytes(b"other source")
        VodDownload.objects.filter(id=self.row.id).update(
            source_key="9:1", relative_path="Films/Dune (2021).mkv"
        )

        def expects_no_part(url, headers, part_path, on_progress, **kwargs):
            self.assertFalse(part_path.exists())
            return writes()(url, headers, part_path, on_progress)

        self.fetch.side_effect = expects_no_part
        self.run_task()
        self.assertEqual(self.row.status, "done")
        self.assertEqual(self.row.source_key, "3:42")

    def test_already_claimed_is_ignored(self):
        VodDownload.objects.filter(id=self.row.id).update(status="downloading")
        self.run_task()
        self.select.assert_not_called()


def capture_log_messages(test):
    """Every message that would reach a handler, whatever the logger setup."""
    messages = []
    patcher = mock.patch.object(
        logging.Logger,
        "callHandlers",
        lambda logger, record: messages.append(record.getMessage()),
    )
    for name in (
        "apps.proxy.vod_proxy.views",
        "apps.m3u.credentials",
        "urllib3.connectionpool",
    ):
        logger = logging.getLogger(name)
        test.addCleanup(logger.setLevel, logger.level)
        logger.setLevel(logging.DEBUG)
    patcher.start()
    test.addCleanup(patcher.stop)
    return messages


class RealSelectionTests(RootMixin, TestCase):
    """Uses the VOD proxy's real source selection and Redis slot accounting."""

    def make_movie(self, password="p"):
        account = M3UAccount.objects.create(
            name="xc",
            account_type="XC",
            server_url="http://provider",
            username="u",
            password=password,
            max_streams=1,
            is_active=True,
        )
        profile = account.profiles.get(is_default=True)
        movie = Movie.objects.create(name="Dune", year=2021)
        M3UMovieRelation.objects.create(
            m3u_account=account,
            movie=movie,
            stream_id="42",
            container_extension="mkv",
        )
        row = VodDownload.objects.create(
            content_type="movie", content_uuid=movie.uuid, title="Dune"
        )
        return profile, row

    def test_downloads_from_provider_and_frees_the_slot(self):
        profile, row = self.make_movie()
        redis = RedisClient.get_client()
        key = profile_connections_key(profile.id)
        redis.delete(key)
        seen = {}

        def fake_fetch(url, headers, part_path, on_progress, **kwargs):
            seen.update(
                url=url,
                slots=int(redis.get(key) or 0),
                marker=redis.get(f"downloads:slot:{row.id}"),
            )
            return writes()(url, headers, part_path, on_progress)

        with mock.patch.object(tasks, "fetch", side_effect=fake_fetch):
            tasks.run_download(row.id)

        row.refresh_from_db()
        self.assertEqual(row.status, "done")
        self.assertEqual((seen["url"], seen["slots"]), (URL, 1))
        self.assertEqual(int(seen["marker"]), profile.id)
        self.assertEqual(int(redis.get(key) or 0), 0)
        self.assertIsNone(redis.get(f"downloads:slot:{row.id}"))

    def test_provider_password_never_reaches_the_logs(self):
        profile, row = self.make_movie(password="s3cretpw")
        # A transforming profile makes the credential helper log URLs too.
        profile.search_pattern = "provider"
        profile.replace_pattern = "provider"
        profile.save()
        RedisClient.get_client().delete(profile_connections_key(profile.id))
        messages = capture_log_messages(self)

        def fake_fetch(url, headers, part_path, on_progress, **kwargs):
            logging.getLogger("urllib3.connectionpool").debug(
                '%s://%s:%s "%s %s %s"', "http", "provider", 80, "GET", url, "200"
            )
            return writes()(url, headers, part_path, on_progress)

        with mock.patch.object(tasks, "fetch", side_effect=fake_fetch):
            tasks.run_download(row.id)

        row.refresh_from_db()
        self.assertEqual(row.status, "done")
        self.assertTrue(messages)
        self.assertEqual([m for m in messages if "s3cretpw" in m], [])

    def test_unusable_account_fails_instead_of_waiting_forever(self):
        profile, row = self.make_movie()
        profile.search_pattern = "no-such-text"
        profile.replace_pattern = "x"
        profile.save()

        class Waited(BaseException):
            pass

        with mock.patch.object(tasks, "enqueue") as enqueue:
            with mock.patch.object(tasks.time, "sleep", side_effect=Waited):
                tasks.run_download(row.id)
        row.refresh_from_db()
        self.assertEqual(row.status, "failed")
        enqueue.assert_not_called()

    def test_slot_left_by_a_crashed_worker_is_released_on_restart(self):
        profile, row = self.make_movie()
        redis = RedisClient.get_client()
        key = profile_connections_key(profile.id)
        redis.delete(key)
        reserve_profile_slot(profile, redis)
        redis.set(f"downloads:slot:{row.id}", profile.id)
        VodDownload.objects.filter(id=row.id).update(status="downloading")

        with mock.patch.object(tasks, "enqueue"):
            tasks.requeue_unfinished()

        self.assertEqual(int(redis.get(key) or 0), 0)
        self.assertIsNone(redis.get(f"downloads:slot:{row.id}"))


class RequeueTests(TestCase):
    def test_requeue_unfinished(self):
        rows = [
            VodDownload.objects.create(
                content_type="movie",
                content_uuid=uuid.uuid4(),
                title=status,
                status=status,
            )
            for status in ("downloading", "queued", "done")
        ]
        with mock.patch.object(tasks, "enqueue") as enqueue:
            self.assertEqual(tasks.requeue_unfinished(), 2)
        self.assertEqual(
            [c.args[0] for c in enqueue.call_args_list], [rows[0].id, rows[1].id]
        )
        rows[0].refresh_from_db()
        self.assertEqual(rows[0].status, "queued")

    def test_task_is_routed_to_the_downloads_queue(self):
        from dispatcharr.celery import app

        self.assertEqual(
            app.conf.task_routes["apps.downloads.tasks.run_download"],
            {"queue": "downloads"},
        )
