import tempfile
from collections import namedtuple
from pathlib import Path
from unittest import mock

import requests
from django.test import SimpleTestCase

from apps.downloads.engine import DownloadCancelled, DownloadError, fetch

URL = "http://host/series/user/secretpass/1.mkv"
Usage = namedtuple("Usage", "total used free")


class FakeResponse:
    def __init__(self, status, headers, body):
        self.status_code = status
        self.headers = requests.structures.CaseInsensitiveDict(headers)
        self.body = body

    def iter_content(self, chunk_size):
        for index in range(0, len(self.body), 3):
            yield self.body[index : index + 3]

    def close(self):
        pass


class FakeSession:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.sent_headers = None

    def get(self, url, headers=None, **kwargs):
        self.sent_headers = headers
        if self.error:
            raise self.error
        return self.response


class FetchTests(SimpleTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.part = Path(tmp.name) / "a" / "film.mkv.part"
        # The tests must not depend on how full the machine running them is.
        disk = mock.patch(
            "apps.downloads.engine.shutil.disk_usage",
            return_value=Usage(10 * 1024**3, 0, 10 * 1024**3),
        )
        disk.start()
        self.addCleanup(disk.stop)

    def run_fetch(self, session, on_progress=lambda done, total: True):
        return fetch(URL, {"User-Agent": "t"}, self.part, on_progress, session=session)

    def seed(self, data):
        self.part.parent.mkdir(parents=True, exist_ok=True)
        self.part.write_bytes(data)

    def assert_error(self, session, retryable):
        with self.assertRaises(DownloadError) as caught:
            self.run_fetch(session)
        self.assertIs(caught.exception.retryable, retryable)
        return caught.exception

    def test_complete_download(self):
        session = FakeSession(FakeResponse(200, {"Content-Length": "6"}, b"abcdef"))
        self.assertEqual(self.run_fetch(session), 6)
        self.assertEqual(self.part.read_bytes(), b"abcdef")

    def test_chunked_download_without_length(self):
        session = FakeSession(
            FakeResponse(200, {"Transfer-Encoding": "chunked"}, b"abcdef")
        )
        self.assertEqual(self.run_fetch(session), 6)

    def test_resume_appends_on_206(self):
        self.seed(b"abc")
        session = FakeSession(
            FakeResponse(206, {"Content-Range": "bytes 3-5/6"}, b"def")
        )
        self.assertEqual(self.run_fetch(session), 6)
        self.assertEqual(self.part.read_bytes(), b"abcdef")
        self.assertEqual(session.sent_headers["Range"], "bytes=3-")

    def test_server_ignoring_range_restarts(self):
        self.seed(b"abc")
        session = FakeSession(FakeResponse(200, {"Content-Length": "6"}, b"abcdef"))
        self.run_fetch(session)
        self.assertEqual(self.part.read_bytes(), b"abcdef")

    def test_mismatched_range_discards_part(self):
        self.seed(b"abc")
        session = FakeSession(
            FakeResponse(206, {"Content-Range": "bytes 0-5/6"}, b"abcdef")
        )
        self.assert_error(session, retryable=True)
        self.assertFalse(self.part.exists())

    def test_416_discards_part(self):
        self.seed(b"abc")
        self.assert_error(FakeSession(FakeResponse(416, {}, b"")), retryable=True)
        self.assertFalse(self.part.exists())

    def test_short_body_is_retryable_and_keeps_part(self):
        session = FakeSession(FakeResponse(200, {"Content-Length": "6"}, b"abc"))
        self.assert_error(session, retryable=True)
        self.assertEqual(self.part.read_bytes(), b"abc")

    def test_html_page_rejected(self):
        session = FakeSession(
            FakeResponse(
                200,
                {"Content-Type": "text/html; charset=utf-8", "Content-Length": "6"},
                b"<html>",
            )
        )
        self.assert_error(session, retryable=False)

    def test_empty_body_rejected(self):
        session = FakeSession(FakeResponse(200, {"Content-Length": "0"}, b""))
        self.assert_error(session, retryable=True)

    def test_http_404_not_retryable(self):
        self.assert_error(FakeSession(FakeResponse(404, {}, b"")), retryable=False)

    def test_http_503_retryable(self):
        self.assert_error(FakeSession(FakeResponse(503, {}, b"")), retryable=True)

    def test_unknown_size_rejected(self):
        self.assert_error(
            FakeSession(FakeResponse(200, {}, b"abcdef")), retryable=False
        )

    def test_cancel(self):
        session = FakeSession(FakeResponse(200, {"Content-Length": "6"}, b"abcdef"))
        with self.assertRaises(DownloadCancelled):
            self.run_fetch(session, on_progress=lambda done, total: False)

    def test_disk_full(self):
        session = FakeSession(FakeResponse(200, {"Content-Length": "6"}, b"abcdef"))
        with mock.patch(
            "apps.downloads.engine.shutil.disk_usage",
            return_value=Usage(10, 10, 0),
        ):
            error = self.assert_error(session, retryable=False)
        self.assertEqual(error.message, "Espace disque insuffisant")

    def test_error_message_has_no_url(self):
        session = FakeSession(error=requests.ConnectionError(URL))
        error = self.assert_error(session, retryable=True)
        self.assertNotIn("secretpass", error.message)
        self.assertNotIn("secretpass", str(error))

    def test_resume_is_refused_when_the_provider_file_changed(self):
        self.seed(b"abc")
        response = FakeResponse(
            206,
            {"Content-Type": "video/mp4", "Content-Range": "bytes 3-5/6"},
            b"def",
        )
        with self.assertRaises(DownloadError) as caught:
            fetch(
                URL, {}, self.part, lambda done, total: True,
                session=FakeSession(response), expected_total=9,
            )
        self.assertTrue(caught.exception.retryable)
        self.assertFalse(self.part.exists())
