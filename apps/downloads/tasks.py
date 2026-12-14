"""Background download of one VOD item, sharing the provider's connection limit."""

import logging
import os
import time
from contextlib import contextmanager

from celery import shared_task
from django.db import close_old_connections, connection

from apps.downloads.engine import (
    DownloadCancelled,
    DownloadError,
    DownloadPreempted,
    fetch,
)
from apps.downloads.models import VodDownload
from apps.downloads.paths import build_relative_path, resolve_inside_root
from apps.m3u.connection_pool import release_profile_slot, reserve_profile_slot
from apps.proxy.vod_proxy.views import _select_vod_stream
from apps.vod.models import Episode, Movie
from core.utils import RedisClient

logger = logging.getLogger(__name__)

SLOT_WAIT_SECONDS = 30
RETRY_SECONDS = 60
MAX_RETRY_SECONDS = 1800
# Consecutive attempts without progress: about two and a half hours of outage.
MAX_ATTEMPTS = 10
WAITING_MESSAGE = "En attente d'une connexion libre"
DVR_PAUSE_MESSAGE = "En pause : enregistrement TV en cours ou imminent"
PLAYBACK_YIELD_MESSAGE = "En pause : session cédée à la lecture"
PREEMPT_RETRY_SECONDS = 30
# Says which profile slot a download holds, in case the worker dies holding it.
SLOT_MARKER = "downloads:slot:"
# These loggers print provider URLs, which carry the account password.
URL_LOGGERS = (
    "apps.proxy.vod_proxy.views",
    "apps.m3u.credentials",
    "urllib3.connectionpool",
    "urllib3.poolmanager",
)


def _has_no_url(record) -> bool:
    return "://" not in record.getMessage()


@contextmanager
def _provider_urls_not_logged():
    loggers = [logging.getLogger(name) for name in URL_LOGGERS]
    for item in loggers:
        item.addFilter(_has_no_url)
    try:
        yield
    finally:
        for item in loggers:
            item.removeFilter(_has_no_url)


def enqueue(download_id, countdown=0):
    run_download.apply_async(args=[download_id], countdown=countdown)


def requeue_unfinished() -> int:
    """Redis is flushed at startup, so queued messages must be sent again."""
    _release_leaked_slots()
    VodDownload.objects.filter(status="downloading").update(status="queued")
    ids = list(VodDownload.objects.filter(status="queued").values_list("id", flat=True))
    for download_id in ids:
        enqueue(download_id)
    return len(ids)


def _release_leaked_slots():
    """Free the slots of a worker that died without releasing them."""
    redis_client = RedisClient.get_client()
    if redis_client is None:
        return
    for key in list(redis_client.scan_iter(f"{SLOT_MARKER}*")):
        profile_id = redis_client.get(key)
        if profile_id is not None:
            release_profile_slot(int(profile_id), redis_client)
        redis_client.delete(key)


def _size_of(path) -> int:
    try:
        return path.stat().st_size
    except FileNotFoundError:
        return 0


def _update(download_id, **fields) -> bool:
    """Write only while this task still owns the row (not cancelled or deleted)."""
    return bool(
        VodDownload.objects.filter(id=download_id, status="downloading").update(
            **fields
        )
    )


def _abandoned(download_id) -> bool:
    status = (
        VodDownload.objects.filter(id=download_id)
        .values_list("status", flat=True)
        .first()
    )
    return status in (None, "cancelled")


def _has_source(row) -> bool:
    """True when a URL can be built, so only a busy connection can be in the way."""
    model = Movie if row.content_type == "movie" else Episode
    content = model.objects.filter(uuid=row.content_uuid).first()
    if content is None:
        return False
    relations = content.m3u_relations.filter(
        m3u_account__is_active=True, m3u_account__account_type="XC"
    ).select_related("m3u_account")
    return any(
        relation.get_stream_url(profile)
        for relation in relations
        for profile in relation.m3u_account.profiles.filter(is_active=True)
    )


def _relation_for(selected):
    relations = list(
        selected["content_obj"].m3u_relations.filter(
            m3u_account=selected["m3u_account"].id
        )
    )
    for relation in relations:
        if relation.get_stream_url(selected["m3u_profile"]) == selected["final_stream_url"]:
            return relation
    raise DownloadError("Source introuvable", True)


def _part_of(target):
    return target.with_name(target.name + ".part")


def _assign_path(row, content_obj, extension) -> str:
    taken = set(
        VodDownload.objects.exclude(id=row.id)
        .exclude(relative_path="")
        .values_list("relative_path", flat=True)
    )
    # Finished files are later moved under "koofr/": their names stay taken.
    taken |= {path.removeprefix("koofr/") for path in taken}
    while True:
        path = build_relative_path(content_obj, row.content_type, extension, taken)
        target = resolve_inside_root(path)
        if not (
            target.exists()
            or _part_of(target).exists()
            or resolve_inside_root(f"koofr/{path}").exists()
        ):
            return path
        taken.add(path)


def _priority_pause_reason(profile, redis_client=None) -> str | None:
    """Return a pause reason if a DVR recording or playback yield owns this profile."""
    if profile is None:
        return None
    try:
        from apps.channels.recording_conflicts import (
            download_yield_key,
            find_blocking_dvr_for_profiles,
            get_profile_capacity,
        )

        if redis_client is not None and getattr(profile, "id", None) is not None:
            ykey = download_yield_key(profile.id)
            if redis_client.exists(ykey):
                redis_client.delete(ykey)
                return PLAYBACK_YIELD_MESSAGE

        if getattr(profile, "m3u_account", None) is not None and get_profile_capacity(profile) > 0:
            if find_blocking_dvr_for_profiles([profile])["blocking"]:
                return DVR_PAUSE_MESSAGE
    except Exception:
        return None
    return None


def _transfer(row, selected, redis_client=None):
    relation = _relation_for(selected)
    account = selected["m3u_account"]
    profile = selected["m3u_profile"]
    source_key = f"{account.id}:{relation.stream_id}"
    if row.source_key and row.source_key != source_key and row.relative_path:
        # A partial file from another source must not be completed by this one.
        _part_of(resolve_inside_root(row.relative_path)).unlink(missing_ok=True)
        row.relative_path = ""
        row.bytes_total = None
    if not row.relative_path:
        row.relative_path = _assign_path(
            row, selected["content_obj"], relation.container_extension
        )
    if not _update(row.id, source_key=source_key, relative_path=row.relative_path):
        raise DownloadCancelled()

    target = resolve_inside_root(row.relative_path)
    part = _part_of(target)
    last_report = 0.0
    last_priority_check = 0.0

    def on_progress(done, total):
        nonlocal last_report, last_priority_check
        now = time.monotonic()
        if now - last_priority_check >= 1:
            last_priority_check = now
            pause_reason = _priority_pause_reason(profile, redis_client)
            if pause_reason:
                raise DownloadPreempted(pause_reason)
        if now - last_report < 1 and done != total:
            return True
        last_report = now
        return _update(row.id, bytes_done=done, bytes_total=total)

    size_before = _size_of(part)
    try:
        size = fetch(
            selected["final_stream_url"],
            {"User-Agent": account.get_user_agent_string(), "Accept": "*/*"},
            part,
            on_progress,
            expected_total=row.bytes_total,
        )
    except DownloadCancelled:
        if _abandoned(row.id):
            part.unlink(missing_ok=True)
        raise
    except DownloadError as error:
        error.progressed = _size_of(part) > size_before
        raise
    os.replace(part, target)
    if not _update(
        row.id, status="done", bytes_done=size, bytes_total=size, error=""
    ) and _abandoned(row.id):
        target.unlink(missing_ok=True)


@shared_task
def run_download(download_id):
    with _provider_urls_not_logged():
        try:
            _run(download_id)
        except Exception as error:
            # Typically the database dropping while a failure was being saved.
            logger.error("Download %s interrupted: %s", download_id, type(error).__name__)
            _recover(download_id)


def _recover(download_id):
    """Do not leave a row "downloading" with no task behind it."""
    for pause in (5, 30, 120):
        time.sleep(pause)
        try:
            if not connection.in_atomic_block:
                close_old_connections()
            row = VodDownload.objects.filter(id=download_id).first()
            if row is None or row.status != "downloading":
                return
            attempts = row.attempts + 1
            retry = attempts < MAX_ATTEMPTS
            if _update(
                download_id,
                status="queued" if retry else "failed",
                attempts=attempts,
                error="Erreur inattendue",
            ) and retry:
                enqueue(download_id, countdown=RETRY_SECONDS)
            return
        except Exception as error:
            logger.error("Download %s not recovered: %s", download_id, type(error).__name__)


def _claim(download_id) -> bool:
    return bool(
        VodDownload.objects.filter(id=download_id, status="queued").update(
            status="downloading"
        )
    )


def _reserve(row):
    """Wait for a free provider connection. None when there is nothing to do.

    The single worker waits here rather than re-queueing every item, so the
    others keep their order.
    """
    while True:
        selected = _select_vod_stream(
            row.content_type,
            row.content_uuid,
            row.m3u_account_id,
            row.stream_id or None,
        )
        wait_message = WAITING_MESSAGE
        if selected:
            redis_client = RedisClient.get_client()
            profile = selected["m3u_profile"]
            pause_reason = _priority_pause_reason(profile, redis_client)
            if pause_reason:
                wait_message = pause_reason
            elif reserve_profile_slot(profile, redis_client)[0]:
                redis_client.set(f"{SLOT_MARKER}{row.id}", profile.id)
                return selected, redis_client
        elif not _has_source(row):
            _update(
                row.id,
                status="failed",
                error="Contenu introuvable chez le fournisseur",
            )
            return None
        if not _update(row.id, status="queued", error=wait_message):
            return None
        time.sleep(SLOT_WAIT_SECONDS)
        if not connection.in_atomic_block:
            close_old_connections()
        if not _claim(row.id):
            return None
        row.refresh_from_db()


def _run(download_id):
    if not _claim(download_id):
        return
    row = VodDownload.objects.get(id=download_id)
    redis_client = None
    reserved_profile_id = None
    try:
        reserved = _reserve(row)
        if reserved is None:
            return
        selected, redis_client = reserved
        reserved_profile_id = selected["m3u_profile"].id
        _update(row.id, error="")
        _transfer(row, selected, redis_client=redis_client)
    except DownloadCancelled:
        pass
    except DownloadPreempted as error:
        if _update(row.id, status="queued", error=error.message):
            enqueue(row.id, countdown=PREEMPT_RETRY_SECONDS)
    except DownloadError as error:
        attempts = 1 if getattr(error, "progressed", False) else row.attempts + 1
        if error.retryable and attempts < MAX_ATTEMPTS:
            if _update(
                row.id, status="queued", attempts=attempts, error=error.message
            ):
                delay = RETRY_SECONDS * 2 ** (attempts - 1)
                enqueue(row.id, countdown=min(delay, MAX_RETRY_SECONDS))
        else:
            _update(
                row.id, status="failed", attempts=attempts, error=error.message
            )
    except OSError as error:
        logger.error("Download %s: file system %s", row.id, type(error).__name__)
        _update(row.id, status="failed", error="Écriture du fichier impossible")
    except Exception as error:
        # The exception text may contain provider credentials: log the type only.
        logger.error("Download %s failed: %s", row.id, type(error).__name__)
        _update(row.id, status="failed", error="Erreur inattendue")
    finally:
        if reserved_profile_id is not None:
            release_profile_slot(reserved_profile_id, redis_client)
            redis_client.delete(f"{SLOT_MARKER}{download_id}")
