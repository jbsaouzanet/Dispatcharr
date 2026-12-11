"""Hand finished videos over to the synced Koofr folders.

The host script (docker/koofr-sync.sh) moves the files, which is instant there;
this command says which ones are finished and records where they went.
"""

import os
from datetime import timedelta
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.channels.models import Recording
from apps.downloads.models import VodDownload
from apps.downloads.paths import downloads_root
from core.models import CoreSettings

KOOFR = "koofr"
# Written by the host script: proves the Koofr folder is really mounted.
MARKER = ".dispatcharr"
# Leaves the end of the recording task time to finish with its file.
SETTLE = timedelta(minutes=15)


def recordings_root() -> Path:
    return Path(os.environ.get("DISPATCHARR_RECORDINGS_DIR", "/data/recordings"))


def _mounted(root) -> bool:
    return (root / KOOFR / MARKER).is_file()


def _movable_downloads():
    if not _mounted(downloads_root()):
        return
    rows = VodDownload.objects.filter(status="done").exclude(relative_path="")
    for row in rows.exclude(relative_path__startswith=f"{KOOFR}/"):
        yield row.id, row.relative_path


def _recording_rel(custom_properties):
    """Path of the recording below the recordings root, if not yet moved."""
    try:
        rel = Path(custom_properties.get("file_path") or "").relative_to(
            recordings_root()
        )
    except ValueError:
        return None
    if not rel.parts or rel.parts[0] == KOOFR or ".." in rel.parts:
        return None
    return rel.as_posix()


def _movable_recordings():
    if not _mounted(recordings_root()):
        return
    comskip = CoreSettings.get_dvr_comskip_enabled()
    ended = Recording.objects.filter(end_time__lt=timezone.now() - SETTLE)
    for recording in ended:
        cp = recording.custom_properties or {}
        if cp.get("status") == "recording" or cp.get("remux_success") is not True:
            continue
        # Commercial removal rewrites the file where it is.
        if comskip and not cp.get("comskip"):
            continue
        rel = _recording_rel(cp)
        if rel:
            yield recording.id, rel


def _require(path):
    if not path.is_file():
        raise CommandError(f"Fichier absent : {path}")


def _download_moved(pk):
    with transaction.atomic():
        row = VodDownload.objects.select_for_update().get(id=pk, status="done")
        if row.relative_path.startswith(f"{KOOFR}/"):
            return
        relative_path = f"{KOOFR}/{row.relative_path}"
        _require(downloads_root() / relative_path)
        VodDownload.objects.filter(id=pk).update(relative_path=relative_path)


def _recording_moved(pk):
    with transaction.atomic():
        recording = Recording.objects.select_for_update().get(id=pk)
        cp = recording.custom_properties or {}
        rel = _recording_rel(cp)
        if rel is None:
            return
        target = recordings_root() / KOOFR / rel
        _require(target)
        cp["file_path"] = str(target)
        # update() leaves the recording's scheduled task alone.
        Recording.objects.filter(id=pk).update(custom_properties=cp)


class Command(BaseCommand):
    help = "Liste les vidéos à déplacer vers Koofr, ou note qu'une l'a été."

    def add_arguments(self, parser):
        parser.add_argument("action", choices=["list", "moved"])
        parser.add_argument("kind", nargs="?", choices=["download", "recording"])
        parser.add_argument("pk", nargs="?", type=int)

    def handle(self, *args, action, kind=None, pk=None, **options):
        if action == "list":
            for name, items in (
                ("download", _movable_downloads()),
                ("recording", _movable_recordings()),
            ):
                for item_id, rel in items:
                    self.stdout.write(f"OFFLOAD\t{name}\t{item_id}\t{rel}")
            return
        if kind is None or pk is None:
            raise CommandError("moved demande un type et un numéro")
        try:
            (_download_moved if kind == "download" else _recording_moved)(pk)
        except (VodDownload.DoesNotExist, Recording.DoesNotExist) as error:
            raise CommandError(str(error)) from error
