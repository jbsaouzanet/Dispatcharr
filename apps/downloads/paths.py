"""File naming for offline downloads. Titles come from providers: untrusted."""

import os
import re
from pathlib import Path

# Leaves room for " (99)", the extension and ".part" under the 255-byte limit.
MAX_NAME_BYTES = 200
_FORBIDDEN = re.compile(r'[\x00-\x1f\x7f/\\:*?"<>|]+')
_EXTENSION = re.compile(r"[A-Za-z0-9]{1,5}")


def downloads_root() -> Path:
    return Path(os.environ.get("DISPATCHARR_DOWNLOADS_DIR", "/data/downloads"))


def _clean(name, max_bytes=MAX_NAME_BYTES) -> str:
    name = _FORBIDDEN.sub(" ", str(name or ""))
    name = re.sub(r"\.{2,}", ".", name)
    name = " ".join(name.split()).strip(" .")
    name = name.encode()[:max_bytes].decode(errors="ignore").strip(" .")
    return name or "Sans titre"


def build_relative_path(content_obj, content_type, extension, taken) -> str:
    extension = str(extension or "").lstrip(".")
    if not _EXTENSION.fullmatch(extension):
        extension = "mp4"

    if content_type == "movie":
        year = getattr(content_obj, "year", None)
        suffix = f" ({year})" if year else ""
        title = str(content_obj.name or "")
        if suffix and title.rstrip().endswith(suffix.strip()):
            title = title.rstrip()[: -len(suffix.strip())]
        folder = "Films"
        stem = _clean(title, MAX_NAME_BYTES - len(suffix)) + suffix
    else:
        series = _clean(content_obj.series.name, MAX_NAME_BYTES - 20)
        season = content_obj.season_number or 0
        number = content_obj.episode_number or 0
        folder = f"Séries/{series}/Saison {season:02d}"
        stem = f"{series} - S{season:02d}E{number:02d}"
        # Without any number, the episode title is what tells files apart.
        if not season and not number and content_obj.name:
            room = MAX_NAME_BYTES - len(f"{series} - ".encode())
            stem = f"{series} - {_clean(content_obj.name, max(room, 20))}"

    # macOS file systems ignore case by default.
    used = {path.casefold() for path in taken}
    candidate = f"{folder}/{stem}.{extension}"
    index = 2
    while candidate.casefold() in used:
        candidate = f"{folder}/{stem} ({index}).{extension}"
        index += 1
    return candidate


def resolve_inside_root(relative_path) -> Path:
    root = downloads_root().resolve()
    target = (root / relative_path).resolve()
    if root not in target.parents:
        raise ValueError("Chemin hors du dossier de téléchargement")
    return target
