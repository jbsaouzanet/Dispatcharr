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
        if (cp.get("processing_job") or {}).get("status") == "running":
            continue
        # Commercial removal writes a derived clip beside the original.
        if comskip and not cp.get("comskip"):
            continue
        if (cp.get("comskip") or {}).get("status") == "running":
            continue
        rel = _recording_rel(cp)
        if rel:
            yield recording.id, rel


def _movable_clips():
    if not _mounted(recordings_root()):
        return
    for recording in Recording.objects.all():
        cp = recording.custom_properties or {}
        if (cp.get("processing_job") or {}).get("status") == "running":
            continue
        for clip in cp.get("derived_clips") or []:
            if not isinstance(clip, dict) or not clip.get("id"):
                continue
            rel = _recording_rel(clip)
            if rel:
                yield f"{recording.id}:{clip['id']}", rel


def _require(path):
    if not path.is_file():
        raise CommandError(f"Fichier absent : {path}")


def _download_moved(pk):
    pk = int(pk)
    with transaction.atomic():
        row = VodDownload.objects.select_for_update().get(id=pk, status="done")
        if row.relative_path.startswith(f"{KOOFR}/"):
            return
        relative_path = f"{KOOFR}/{row.relative_path}"
        _require(downloads_root() / relative_path)
        VodDownload.objects.filter(id=pk).update(relative_path=relative_path)


def _recording_moved(pk):
    pk = int(pk)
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


def _clip_moved(pk):
    if ":" not in str(pk):
        raise CommandError(f"Identifiant de clip invalide : {pk}")
    rec_id_str, clip_id = str(pk).split(":", 1)
    rec_id = int(rec_id_str)
    with transaction.atomic():
        recording = Recording.objects.select_for_update().get(id=rec_id)
        cp = (recording.custom_properties or {}).copy()
        clips = [dict(c) for c in (cp.get("derived_clips") or []) if isinstance(c, dict)]
        target_clip = next((c for c in clips if c.get("id") == clip_id), None)
        if target_clip is None:
            raise Recording.DoesNotExist(f"Clip {clip_id} absent")
        rel = _recording_rel(target_clip)
        if rel is None:
            return
        target = recordings_root() / KOOFR / rel
        _require(target)
        target_clip["file_path"] = str(target)
        cp["derived_clips"] = clips
        Recording.objects.filter(id=rec_id).update(custom_properties=cp)


class Command(BaseCommand):
    help = "Liste les vidéos à déplacer vers Koofr, ou note qu'une l'a été."

    def add_arguments(self, parser):
        parser.add_argument("action", choices=["list", "moved"])
        parser.add_argument("kind", nargs="?", choices=["download", "recording", "clip"])
        parser.add_argument("pk", nargs="?")

    def handle(self, *args, action, kind=None, pk=None, **options):
        if action == "list":
            for name, items in (
                ("download", _movable_downloads()),
                ("recording", _movable_recordings()),
                ("clip", _movable_clips()),
            ):
                for item_id, rel in items:
                    self.stdout.write(f"OFFLOAD\t{name}\t{item_id}\t{rel}")
            return
        if kind is None or pk is None:
            raise CommandError("moved demande un type et un numéro")
        handlers = {
            "download": _download_moved,
            "recording": _recording_moved,
            "clip": _clip_moved,
        }
        try:
            handlers[kind](pk)
        except (VodDownload.DoesNotExist, Recording.DoesNotExist, ValueError) as error:
            raise CommandError(str(error)) from error
