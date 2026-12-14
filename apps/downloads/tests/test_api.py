import uuid
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import IntegrityError, connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from apps.downloads.models import VodDownload
from apps.downloads.tests.test_tasks import RootMixin
from apps.m3u.models import M3UAccount
from apps.vod.models import (
    Episode,
    M3UMovieRelation,
    Movie,
    Series,
    VODLogo,
)

User = get_user_model()
BASE = "/api/downloads/"


class ApiSetup(RootMixin):
    def setUp(self):
        super().setUp()
        admin = User.objects.create_user(username="boss", password="x", user_level=10)
        self.client = APIClient()
        self.client.force_authenticate(admin)
        patcher = mock.patch("apps.downloads.api_views.enqueue")
        self.enqueue = patcher.start()
        self.addCleanup(patcher.stop)
        series = Series.objects.create(name="Lost")
        self.episodes = [
            Episode.objects.create(
                series=series, name=f"Ep {n}", season_number=2, episode_number=n
            )
            for n in (1, 2)
        ]

    def create(self, uuids=None, content_type="episode", **extra):
        if uuids is None:
            uuids = [str(e.uuid) for e in self.episodes]
        return self.client.post(
            BASE,
            {"content_type": content_type, "content_uuids": uuids, **extra},
            format="json",
        )

    def row(self, **fields):
        defaults = {
            "content_type": "movie",
            "content_uuid": uuid.uuid4(),
            "title": "Dune",
        }
        return VodDownload.objects.create(**{**defaults, **fields})

class DownloadApiTests(ApiSetup, TestCase):
    def test_non_admin_forbidden(self):
        user = User.objects.create_user(username="kid", password="x", user_level=1)
        client = APIClient()
        client.force_authenticate(user)
        row = self.row(status="failed")
        for method, url in (
            ("get", BASE),
            ("post", BASE),
            ("post", f"{BASE}{row.id}/cancel/"),
            ("post", f"{BASE}{row.id}/retry/"),
            ("delete", f"{BASE}{row.id}/"),
        ):
            with self.subTest(method=method, url=url):
                self.assertEqual(getattr(client, method)(url).status_code, 403)
        self.assertEqual(VodDownload.objects.count(), 1)

    def test_create_enqueues_each(self):
        response = self.create(m3u_account_id=5)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data, {"created": 2, "skipped": 0})
        rows = list(VodDownload.objects.all())
        self.assertEqual(rows[0].title, "Lost - S02E01 - Ep 1")
        self.assertEqual(rows[0].m3u_account_id, 5)
        self.assertEqual(
            [c.args[0] for c in self.enqueue.call_args_list], [r.id for r in rows]
        )

    def test_same_content_cannot_have_two_rows(self):
        content_uuid = uuid.uuid4()
        self.row(content_uuid=content_uuid)
        with self.assertRaises(IntegrityError):
            self.row(content_uuid=content_uuid)

    def test_row_created_by_a_concurrent_request_is_not_duplicated(self):
        target = self.episodes[0]

        def other_request_wins(content, content_type):
            VodDownload.objects.create(
                content_type=content_type,
                content_uuid=content.uuid,
                title="from the other tab",
            )
            return "title"

        with mock.patch(
            "apps.downloads.api_views._title", side_effect=other_request_wins
        ):
            response = self.create([str(target.uuid)])

        self.assertEqual(response.data, {"created": 0, "skipped": 1})
        self.assertEqual(VodDownload.objects.count(), 1)
        self.enqueue.assert_not_called()

    def downloaded_before_a_catalogue_refresh(self):
        account = M3UAccount.objects.create(
            name="xc", account_type="XC", server_url="http://provider",
            username="u", password="p", is_active=True,
        )
        movie = Movie.objects.create(name="Dune", year=2021)
        M3UMovieRelation.objects.create(
            m3u_account=account, movie=movie, stream_id="42"
        )
        (self.root / "Films").mkdir()
        (self.root / "Films" / "Dune.mkv").write_bytes(b"v")
        self.row(
            status="done",
            source_key=f"{account.id}:42",
            relative_path="Films/Dune.mkv",
        )
        return movie

    def test_list_follows_content_whose_uuid_changed(self):
        movie = self.downloaded_before_a_catalogue_refresh()
        items = self.client.get(BASE).data
        self.assertEqual([str(i["content_uuid"]) for i in items], [str(movie.uuid)])

    def test_content_whose_uuid_changed_is_not_downloaded_again(self):
        movie = self.downloaded_before_a_catalogue_refresh()
        response = self.create([str(movie.uuid)], content_type="movie")
        self.assertEqual(response.data, {"created": 0, "skipped": 1})
        self.assertEqual(VodDownload.objects.count(), 1)

    def test_create_movie_title(self):
        movie = Movie.objects.create(name="Dune", year=2021)
        self.create([str(movie.uuid)], content_type="movie", stream_id="42")
        row = VodDownload.objects.get()
        self.assertEqual((row.title, row.stream_id), ("Dune (2021)", "42"))

    def test_create_skips_duplicates(self):
        self.create()
        self.assertEqual(self.create().data, {"created": 0, "skipped": 2})
        self.assertEqual(VodDownload.objects.count(), 2)

    def test_create_reuses_done_row_when_file_deleted(self):
        target = self.root / "Films" / "a.mkv"
        target.parent.mkdir(parents=True)
        target.write_bytes(b"x")
        movie = Movie.objects.create(name="Dune")
        row = self.row(
            content_uuid=movie.uuid, status="done", relative_path="Films/a.mkv"
        )
        body = ([str(movie.uuid)], "movie")
        self.assertEqual(self.create(*body).data, {"created": 0, "skipped": 1})
        target.unlink()
        self.assertEqual(self.create(*body).data, {"created": 1, "skipped": 0})
        row.refresh_from_db()
        self.assertEqual((row.status, row.bytes_done), ("queued", 0))
        self.assertEqual(VodDownload.objects.count(), 1)

    def test_create_unknown_uuid_is_400_and_creates_nothing(self):
        response = self.create([str(self.episodes[0].uuid), str(uuid.uuid4())])
        self.assertEqual(response.status_code, 400)
        self.assertEqual(VodDownload.objects.count(), 0)
        self.enqueue.assert_not_called()

    def test_create_rejects_bad_payload(self):
        self.assertEqual(self.create([]).status_code, 400)
        self.assertEqual(self.create(["nope"]).status_code, 400)
        self.assertEqual(self.create(content_type="series").status_code, 400)

    def test_cancel_and_retry_transitions(self):
        part = self.root / "Films" / "a.mkv.part"
        part.parent.mkdir(parents=True)
        part.write_bytes(b"x")
        row = self.row(status="queued", relative_path="Films/a.mkv", attempts=2)
        self.assertEqual(
            self.client.post(f"{BASE}{row.id}/retry/").status_code, 409
        )
        self.assertEqual(
            self.client.post(f"{BASE}{row.id}/cancel/").status_code, 200
        )
        self.assertFalse(part.exists())
        self.assertEqual(
            self.client.post(f"{BASE}{row.id}/cancel/").status_code, 409
        )
        self.assertEqual(
            self.client.post(f"{BASE}{row.id}/retry/").status_code, 200
        )
        row.refresh_from_db()
        self.assertEqual((row.status, row.attempts), ("queued", 0))
        self.enqueue.assert_called_once_with(row.id)

    def test_delete_removes_files(self):
        target = self.root / "Films" / "a.mkv"
        target.parent.mkdir(parents=True)
        target.write_bytes(b"x")
        part = target.with_name("a.mkv.part")
        part.write_bytes(b"x")
        row = self.row(status="done", relative_path="Films/a.mkv")
        self.assertEqual(self.client.delete(f"{BASE}{row.id}/").status_code, 204)
        self.assertFalse(target.exists() or part.exists())
        self.assertEqual(VodDownload.objects.count(), 0)

    def test_list_reports_file_presence_and_no_provider_url(self):
        self.row(status="done", relative_path="Films/gone.mkv", source_key="3:42")
        response = self.client.get(BASE)
        item = response.data[0]
        self.assertFalse(item["file_exists"])
        self.assertNotIn("source_key", item)
        self.assertNotIn("http", response.content.decode())


class ListMediaTests(ApiSetup, TestCase):
    def listed(self):
        return {r["title"]: r["media"] for r in self.client.get(BASE).json()}

    def test_episode_carries_its_series_and_season(self):
        series = self.episodes[0].series
        series.logo = VODLogo.objects.create(name="p", url="http://img/p.jpg")
        series.year, series.rating, series.genre = 2018, "8", "Drama"
        series.description = "Family"
        series.save()
        self.row(content_type="episode", content_uuid=self.episodes[0].uuid, title="a")

        media = self.listed()["a"]

        self.assertEqual(media["uuid"], str(series.uuid))
        self.assertEqual(
            [media[k] for k in ("name", "year", "rating", "genre", "description")],
            ["Lost", 2018, "8", "Drama", "Family"],
        )
        self.assertEqual(
            [media[k] for k in ("season", "episode", "episode_name")], [2, 1, "Ep 1"]
        )
        self.assertEqual(media["logo"]["url"], "http://img/p.jpg")
        self.assertIn("/api/vod/vodlogos/", media["logo"]["cache_url"])

    def test_movie_carries_its_own_details(self):
        movie = Movie.objects.create(name="Dune", year=2021)
        self.row(content_uuid=movie.uuid, title="m")

        media = self.listed()["m"]

        self.assertEqual((media["name"], media["year"]), ("Dune", 2021))
        self.assertIsNone(media["logo"])
        self.assertIsNone(media["season"])

    def test_content_gone_from_the_catalog_has_no_details(self):
        self.row(title="gone")
        self.assertIsNone(self.listed()["gone"])

    def test_queries_do_not_grow_with_the_number_of_rows(self):
        def count():
            with CaptureQueriesContext(connection) as queries:
                self.client.get(BASE)
            return len(queries)

        self.row(content_type="episode", content_uuid=self.episodes[0].uuid)
        one = count()
        self.row(content_type="episode", content_uuid=self.episodes[1].uuid)
        self.assertEqual(count(), one)
