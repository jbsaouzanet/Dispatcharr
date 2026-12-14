"""HTTP transfer of one VOD file into a ".part" file, with resume."""

import re
import shutil
from pathlib import Path

import requests

CHUNK_SIZE = 1024 * 1024
DISK_MARGIN = 1024**3
_CONTENT_RANGE = re.compile(r"bytes (\d+)-\d+/(\d+)")


class DownloadError(Exception):
    """A failed transfer. The message is shown to the user: never put a URL in it."""

    def __init__(self, message, retryable):
        super().__init__(message)
        self.message = message
        self.retryable = retryable


class DownloadCancelled(Exception):
    pass


class DownloadPreempted(Exception):
    """Transfer paused cleanly so a higher-priority DVR or playback can use the slot."""

    def __init__(self, message="En pause : session requise par un autre flux"):
        super().__init__(message)
        self.message = message


def fetch(
    url, headers, part_path, on_progress, session=requests, expected_total=None
) -> int:
    part_path = Path(part_path)
    part_path.parent.mkdir(parents=True, exist_ok=True)
    offset = part_path.stat().st_size if part_path.exists() else 0

    request_headers = {**headers, "Accept-Encoding": "identity"}
    if offset:
        request_headers["Range"] = f"bytes={offset}-"

    try:
        response = session.get(
            url, headers=request_headers, stream=True, timeout=(10, 60)
        )
        try:
            return _receive(response, part_path, offset, on_progress, expected_total)
        finally:
            response.close()
    except requests.RequestException:
        # "from None": the original exception carries the credential-bearing URL.
        raise DownloadError("Connexion au fournisseur interrompue", True) from None


def _receive(response, part_path, offset, on_progress, expected_total):
    status = response.status_code
    if status == 416:
        part_path.unlink(missing_ok=True)
        raise DownloadError("Reprise refusée par le fournisseur", True)
    if status not in (200, 206):
        retryable = status >= 500 or status in (408, 429)
        raise DownloadError(f"Le fournisseur a répondu {status}", retryable)

    content_type = response.headers.get("Content-Type", "").lower()
    if content_type.startswith(("text/", "application/json")):
        raise DownloadError("Le fournisseur n'a pas renvoyé une vidéo", False)

    length = response.headers.get("Content-Length")
    if status == 206:
        match = _CONTENT_RANGE.match(response.headers.get("Content-Range", ""))
        if not match or int(match.group(1)) != offset:
            part_path.unlink(missing_ok=True)
            raise DownloadError("Reprise incohérente du fournisseur", True)
        total = int(match.group(2))
        if expected_total and total != expected_total:
            part_path.unlink(missing_ok=True)
            raise DownloadError("Le fichier a changé chez le fournisseur", True)
    else:
        offset = 0
        total = int(length) if length is not None else None
        chunked = "chunked" in response.headers.get("Transfer-Encoding", "").lower()
        if total is None and not chunked:
            raise DownloadError("Taille du fichier inconnue", False)

    remaining = (total - offset) if total is not None else 0
    if shutil.disk_usage(part_path.parent).free < remaining + DISK_MARGIN:
        raise DownloadError("Espace disque insuffisant", False)

    done = offset
    with open(part_path, "ab" if offset else "wb") as handle:
        for chunk in response.iter_content(CHUNK_SIZE):
            handle.write(chunk)
            done += len(chunk)
            if not on_progress(done, total):
                raise DownloadCancelled()

    if done == 0 or (total is not None and done != total):
        raise DownloadError("Fichier incomplet", True)
    return done
