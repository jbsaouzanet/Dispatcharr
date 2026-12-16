"""Conflict analysis, priority scheduling, and preemption for single-session pools."""

from __future__ import annotations

import logging
import time
from datetime import timedelta
from typing import Any, Iterable, Optional

from django.utils import timezone

from apps.m3u.connection_pool import (
    get_enforced_server_group_for_profile,
    get_profile_credential_fingerprint,
    pool_has_capacity_for_profile,
)

logger = logging.getLogger(__name__)

TURNAROUND_SECONDS = 10
VOD_PAUSE_LEAD_SECONDS = 300
TERMINAL_RECORDING_STATUSES = frozenset({"completed", "stopped", "interrupted", "failed"})
DOWNLOAD_SLOT_PREFIX = "downloads:slot:"
DOWNLOAD_YIELD_KEY_PREFIX = "downloads:yield:"
DEFAULT_YIELD_TTL_SECONDS = 25


def download_yield_key(profile_id: int) -> str:
    """Redis flag signaling a running VOD download on this profile to pause."""
    return f"{DOWNLOAD_YIELD_KEY_PREFIX}{profile_id}"


def get_profile_pool_key(profile) -> tuple:
    """Return a hashable key identifying the provider connection pool for a profile."""
    group = get_enforced_server_group_for_profile(profile)
    if group is not None:
        fp = get_profile_credential_fingerprint(profile)
        if fp:
            return ("group", group.id, fp)
    return ("profile", getattr(profile, "id", id(profile)))


def get_profile_capacity(profile) -> int:
    """Return max concurrent streams for a profile (0 means unlimited)."""
    try:
        return int(getattr(profile, "max_streams", 0) or 0)
    except (TypeError, ValueError):
        return 0


def get_channel_profiles(channel) -> list:
    """Return deduplicated active M3UAccountProfile rows ordered like Channel.get_stream."""
    if channel is None:
        return []
    seen_ids: set[int] = set()
    ordered: list = []
    streams = (
        channel.streams.select_related("m3u_account")
        .prefetch_related("m3u_account__profiles")
        .order_by("channelstream__order")
    )
    for stream in streams:
        account = getattr(stream, "m3u_account", None)
        if not account or not account.is_active:
            continue
        active_profiles = [p for p in account.profiles.all() if p.is_active]
        active_profiles.sort(key=lambda p: (0 if p.is_default else 1, p.id))
        for profile in active_profiles:
            if profile.id not in seen_ids:
                seen_ids.add(profile.id)
                ordered.append(profile)
    return ordered


def get_vod_profiles(content_type: str, content_uuid: str, m3u_account_id: Optional[int] = None) -> list:
    """Return deduplicated active XC M3UAccountProfile rows for a Movie or Episode."""
    from apps.vod.models import Episode, Movie

    model = Movie if content_type == "movie" else Episode
    content = model.objects.filter(uuid=content_uuid).first()
    if content is None:
        return []

    relations = content.m3u_relations.filter(
        m3u_account__is_active=True,
        m3u_account__account_type="XC",
    ).select_related("m3u_account").prefetch_related("m3u_account__profiles")
    if m3u_account_id is not None:
        relations = relations.filter(m3u_account_id=m3u_account_id)

    seen_ids: set[int] = set()
    ordered: list = []
    for relation in relations:
        account = relation.m3u_account
        active_profiles = [p for p in account.profiles.all() if p.is_active]
        active_profiles.sort(key=lambda p: (0 if p.is_default else 1, p.id))
        for profile in active_profiles:
            if profile.id not in seen_ids:
                seen_ids.add(profile.id)
                ordered.append(profile)
    return ordered


def get_effective_capacity_for_profiles(profiles: Iterable) -> int:
    """Total distinct provider sessions across profiles (0 if any is unlimited)."""
    pool_capacities: dict[tuple, int] = {}
    for profile in profiles:
        cap = get_profile_capacity(profile)
        if cap <= 0:
            return 0
        key = get_profile_pool_key(profile)
        # Shared pool capacity is bounded by the profile's limit.
        pool_capacities[key] = min(pool_capacities.get(key, cap), cap) if key in pool_capacities else cap
    return sum(pool_capacities.values())


def _profiles_share_pool(profiles_a: Iterable, profiles_b: Iterable) -> bool:
    keys_a = {get_profile_pool_key(p) for p in profiles_a}
    if not keys_a:
        return False
    return any(get_profile_pool_key(p) in keys_a for p in profiles_b)


def _normalize_aware(dt):
    if dt is None:
        return None
    if timezone.is_naive(dt):
        return timezone.make_aware(dt, timezone.get_current_timezone())
    return dt


def apply_epg_offsets(start_time, end_time, custom_properties=None, *, current_time=None):
    """Apply global DVR pre/post offsets for EPG-based schedules and clamp past start_time."""
    from core.models import CoreSettings

    start_time = _normalize_aware(start_time)
    end_time = _normalize_aware(end_time)
    current_time = current_time or timezone.now()

    is_epg_based = isinstance(custom_properties, dict) and isinstance(
        custom_properties.get("program"), dict
    )
    if is_epg_based and start_time and end_time:
        try:
            pre_min = int(CoreSettings.get_dvr_pre_offset_minutes())
        except Exception:
            pre_min = 0
        try:
            post_min = int(CoreSettings.get_dvr_post_offset_minutes())
        except Exception:
            post_min = 0
        if pre_min > 0:
            start_time = start_time - timedelta(minutes=pre_min)
        if post_min > 0:
            end_time = end_time + timedelta(minutes=post_min)

    if start_time and start_time < current_time:
        start_time = current_time
    return start_time, end_time


def recording_title(recording) -> str:
    cp = getattr(recording, "custom_properties", None) or {}
    program = cp.get("program") if isinstance(cp, dict) else None
    if isinstance(program, dict) and program.get("title"):
        return str(program["title"])
    channel = getattr(recording, "channel", None)
    return getattr(channel, "name", f"Recording #{recording.id}")


def recording_status(recording) -> str:
    cp = getattr(recording, "custom_properties", None) or {}
    if isinstance(cp, dict):
        return str(cp.get("status") or "")
    return ""


def recording_has_started(recording, now=None) -> bool:
    now = now or timezone.now()
    if recording_status(recording) == "recording":
        return True
    start = _normalize_aware(recording.start_time)
    return bool(start and start <= now)


def serialize_conflict_recording(recording, now=None) -> dict[str, Any]:
    now = now or timezone.now()
    return {
        "id": recording.id,
        "channel_id": recording.channel_id,
        "channel_name": getattr(recording.channel, "name", ""),
        "title": recording_title(recording),
        "start_time": _normalize_aware(recording.start_time).isoformat(),
        "end_time": _normalize_aware(recording.end_time).isoformat(),
        "status": recording_status(recording) or "scheduled",
        "has_started": recording_has_started(recording, now),
    }


def get_active_or_scheduled_recordings(now=None, exclude_id=None):
    """Return non-terminal Recording rows whose end_time has not passed."""
    from apps.channels.models import Recording

    now = now or timezone.now()
    qs = Recording.objects.filter(
        end_time__gt=now - timedelta(seconds=TURNAROUND_SECONDS)
    ).select_related("channel").order_by("start_time", "id")
    if exclude_id is not None:
        qs = qs.exclude(pk=exclude_id)
    return [
        rec
        for rec in qs
        if recording_status(rec) not in TERMINAL_RECORDING_STATUSES
    ]


def _serialize_resolution(
    mode: str,
    action: str,
    label: str,
    description: str,
    *,
    proposed_start,
    proposed_end,
    adjustments: list[dict[str, Any]],
    recommended: bool = False,
) -> dict[str, Any]:
    return {
        "mode": mode,
        "action": action,
        "label": label,
        "description": description,
        "recommended": recommended,
        "proposed_start_time": proposed_start.isoformat() if proposed_start else None,
        "proposed_end_time": proposed_end.isoformat() if proposed_end else None,
        "adjustments": adjustments,
    }


def analyze_recording_conflicts(
    channel,
    start_time,
    end_time,
    *,
    now=None,
    exclude_recording_id=None,
    turnaround_seconds: int = TURNAROUND_SECONDS,
) -> dict[str, Any]:
    """Analyze single/constrained-session overlaps for a proposed DVR recording."""
    now = now or timezone.now()
    start_time = _normalize_aware(start_time)
    end_time = _normalize_aware(end_time)
    turnaround = timedelta(seconds=turnaround_seconds)

    target_profiles = get_channel_profiles(channel)
    effective_capacity = get_effective_capacity_for_profiles(target_profiles)

    base_result = {
        "has_conflict": False,
        "effective_capacity": effective_capacity,
        "is_single_session": effective_capacity == 1,
        "turnaround_seconds": turnaround_seconds,
        "proposed_start_time": start_time.isoformat(),
        "proposed_end_time": end_time.isoformat(),
        "before_conflicts": [],
        "after_conflicts": [],
        "covering_conflicts": [],
        "resolutions": [],
    }

    if effective_capacity <= 0 or not start_time or not end_time or end_time <= start_time:
        return base_result

    recordings = get_active_or_scheduled_recordings(
        now=now, exclude_id=exclude_recording_id
    )

    # Filter recordings that compete for the same constrained pool.
    channel_profiles_cache: dict[int, list] = {}
    overlapping = []
    for rec in recordings:
        rec_start = _normalize_aware(rec.start_time)
        rec_end = _normalize_aware(rec.end_time)
        if not (rec_start - turnaround < end_time and rec_end + turnaround > start_time):
            continue
        if not rec.channel_id or not rec.channel:
            continue
        c_profiles = channel_profiles_cache.get(rec.channel_id)
        if c_profiles is None:
            c_profiles = get_channel_profiles(rec.channel)
            channel_profiles_cache[rec.channel_id] = c_profiles
        if _profiles_share_pool(target_profiles, c_profiles):
            overlapping.append(rec)

    if len(overlapping) < effective_capacity:
        return base_result

    # Classify conflicts around the proposed [start_time, end_time] window.
    before_recs = []
    after_recs = []
    covering_recs = []
    for rec in overlapping:
        rec_start = _normalize_aware(rec.start_time)
        rec_end = _normalize_aware(rec.end_time)
        if rec_start < start_time and rec_end + turnaround > start_time:
            if rec_end >= end_time:
                covering_recs.append(rec)
            else:
                before_recs.append(rec)
        elif rec_start == start_time and rec_end >= end_time:
            covering_recs.append(rec)
        else:
            after_recs.append(rec)

    before_serialized = [serialize_conflict_recording(r, now) for r in before_recs]
    after_serialized = [serialize_conflict_recording(r, now) for r in after_recs]
    covering_serialized = [serialize_conflict_recording(r, now) for r in covering_recs]

    resolutions: list[dict[str, Any]] = []
    any_before_started = any(recording_has_started(r, now) for r in before_recs + covering_recs)
    all_conflict_recs = before_recs + after_recs + covering_recs
    none_started = not any(recording_has_started(r, now) for r in all_conflict_recs)

    # 1. Cut existing (before and/or after) so the new recording keeps full times.
    #    Cutting a "before" recording is ONLY allowed if it has NOT started yet.
    if not covering_recs:
        if before_recs and after_recs and not any_before_started:
            adj = []
            possible = True
            for r in before_recs:
                new_r_end = start_time - turnaround
                if _normalize_aware(r.start_time) >= new_r_end:
                    possible = False
                    break
                adj.append({
                    "id": r.id,
                    "title": recording_title(r),
                    "operation": "trim_end",
                    "new_start_time": _normalize_aware(r.start_time).isoformat(),
                    "new_end_time": new_r_end.isoformat(),
                })
            for r in after_recs:
                new_r_start = end_time + turnaround
                if new_r_start >= _normalize_aware(r.end_time):
                    possible = False
                    break
                adj.append({
                    "id": r.id,
                    "title": recording_title(r),
                    "operation": "trim_start",
                    "new_start_time": new_r_start.isoformat(),
                    "new_end_time": _normalize_aware(r.end_time).isoformat(),
                })
            if possible and adj:
                resolutions.append(
                    _serialize_resolution(
                        "trim_existing",
                        "cut_both",
                        "Enregistrer en entier (couper fin d'avant et début d'après)",
                        "Conserve les horaires complets du nouveau programme en rognant les enregistrements prévus avant et après.",
                        proposed_start=start_time,
                        proposed_end=end_time,
                        adjustments=adj,
                        recommended=True,
                    )
                )

        if before_recs and not after_recs and not any_before_started:
            adj = []
            possible = True
            for r in before_recs:
                new_r_end = start_time - turnaround
                if _normalize_aware(r.start_time) >= new_r_end:
                    possible = False
                    break
                adj.append({
                    "id": r.id,
                    "title": recording_title(r),
                    "operation": "trim_end",
                    "new_start_time": _normalize_aware(r.start_time).isoformat(),
                    "new_end_time": new_r_end.isoformat(),
                })
            if possible and adj:
                resolutions.append(
                    _serialize_resolution(
                        "trim_existing",
                        "cut_before",
                        "Enregistrer en entier (couper la fin du précédent)",
                        "L'enregistrement prévu avant n'a pas commencé : il s'arrêtera juste avant celui-ci.",
                        proposed_start=start_time,
                        proposed_end=end_time,
                        adjustments=adj,
                    )
                )

        if after_recs and not before_recs:
            adj = []
            possible = True
            for r in after_recs:
                new_r_start = end_time + turnaround
                if new_r_start >= _normalize_aware(r.end_time):
                    possible = False
                    break
                adj.append({
                    "id": r.id,
                    "title": recording_title(r),
                    "operation": "trim_start",
                    "new_start_time": new_r_start.isoformat(),
                    "new_end_time": _normalize_aware(r.end_time).isoformat(),
                })
            if possible and adj:
                resolutions.append(
                    _serialize_resolution(
                        "trim_existing",
                        "cut_after",
                        "Enregistrer en entier (décaler le début du suivant)",
                        "Le nouvel enregistrement va jusqu'au bout ; le suivant démarrera juste après.",
                        proposed_start=start_time,
                        proposed_end=end_time,
                        adjustments=adj,
                    )
                )

    # 2. If before is already started AND after exists, allow starting after A and cutting C.
    if before_recs and after_recs and any_before_started and not covering_recs:
        trim_start = max(_normalize_aware(r.end_time) + turnaround for r in before_recs)
        if trim_start < end_time:
            adj = []
            possible = True
            for r in after_recs:
                new_r_start = end_time + turnaround
                if new_r_start >= _normalize_aware(r.end_time):
                    possible = False
                    break
                adj.append({
                    "id": r.id,
                    "title": recording_title(r),
                    "operation": "trim_start",
                    "new_start_time": new_r_start.isoformat(),
                    "new_end_time": _normalize_aware(r.end_time).isoformat(),
                })
            if possible and adj:
                resolutions.append(
                    _serialize_resolution(
                        "trim_new_and_cut_after",
                        "start_after_and_cut_after",
                        "Commencer après l'en-cours et décaler le suivant",
                        "Protège l'enregistrement déjà commencé, puis décale le début du suivant.",
                        proposed_start=trim_start,
                        proposed_end=end_time,
                        adjustments=adj,
                        recommended=True,
                    )
                )

    # 3. Trim the new recording to fit into the remaining free window (leaving existing intact).
    if not covering_recs:
        free_start = (
            max(_normalize_aware(r.end_time) + turnaround for r in before_recs)
            if before_recs
            else start_time
        )
        free_end = (
            min(_normalize_aware(r.start_time) - turnaround for r in after_recs)
            if after_recs
            else end_time
        )
        if free_start < free_end:
            if before_recs and after_recs:
                action = "free_window"
                label = "Garder les autres intacts (fenêtre libre uniquement)"
                desc = "Enregistre uniquement le créneau disponible entre les deux enregistrements prévus."
            elif before_recs:
                action = "start_after"
                label = "Commencer après l'enregistrement précédent"
                desc = "Laisse l'enregistrement précédent se terminer, puis démarre celui-ci automatiquement."
            else:
                action = "end_before"
                label = "Terminer avant l'enregistrement suivant"
                desc = "Arrête cet enregistrement avant le début du suivant pour libérer la session."
            resolutions.append(
                _serialize_resolution(
                    "trim_new",
                    action,
                    label,
                    desc,
                    proposed_start=free_start,
                    proposed_end=free_end,
                    adjustments=[],
                    recommended=not any(r["recommended"] for r in resolutions),
                )
            )

    # 4. Replace non-started conflicting recordings completely.
    if none_started and all_conflict_recs:
        resolutions.append(
            _serialize_resolution(
                "replace",
                "replace_existing",
                "Remplacer les enregistrements en conflit",
                "Annule les enregistrements programmés en conflit et enregistre ce programme en entier.",
                proposed_start=start_time,
                proposed_end=end_time,
                adjustments=[
                    {"id": r.id, "title": recording_title(r), "operation": "delete"}
                    for r in all_conflict_recs
                ],
            )
        )

    return {
        "has_conflict": True,
        "effective_capacity": effective_capacity,
        "is_single_session": effective_capacity == 1,
        "turnaround_seconds": turnaround_seconds,
        "proposed_start_time": start_time.isoformat(),
        "proposed_end_time": end_time.isoformat(),
        "before_conflicts": before_serialized,
        "after_conflicts": after_serialized,
        "covering_conflicts": covering_serialized,
        "resolutions": resolutions,
    }


def apply_conflict_resolution(
    resolution: dict[str, Any],
    *,
    now=None,
) -> list[int]:
    """Apply adjustment/delete operations on existing scheduled recordings before create."""
    from apps.channels.models import Recording

    if not isinstance(resolution, dict):
        return []
    now = now or timezone.now()
    adjustments = resolution.get("adjustments") or []
    touched_ids: list[int] = []

    for item in adjustments:
        rec_id = item.get("id")
        op = item.get("operation")
        if not rec_id or not op:
            continue
        rec = Recording.objects.filter(pk=rec_id).first()
        if rec is None:
            continue

        if op == "delete":
            if recording_has_started(rec, now):
                raise ValueError(
                    f"Impossible de supprimer l'enregistrement en cours #{rec.id}."
                )
            rec.delete()
            touched_ids.append(rec_id)
        elif op in ("trim_end", "trim_start"):
            if op == "trim_end" and recording_has_started(rec, now):
                raise ValueError(
                    f"Impossible de couper l'enregistrement déjà démarré #{rec.id}."
                )
            from django.utils.dateparse import parse_datetime

            new_start = parse_datetime(item["new_start_time"]) if item.get("new_start_time") else rec.start_time
            new_end = parse_datetime(item["new_end_time"]) if item.get("new_end_time") else rec.end_time
            new_start = _normalize_aware(new_start)
            new_end = _normalize_aware(new_end)
            if not new_start or not new_end or new_end <= new_start:
                raise ValueError(
                    f"Créneau ajusté invalide pour l'enregistrement #{rec.id}."
                )
            rec.start_time = new_start
            rec.end_time = new_end
            # Save without update_fields so pre_save/post_save re-schedule the Beat task.
            rec.save()
            touched_ids.append(rec_id)

    return touched_ids


def find_blocking_dvr_for_profiles(
    profiles: Iterable,
    *,
    now=None,
    lead_seconds: int = VOD_PAUSE_LEAD_SECONDS,
    exclude_channel_id: Optional[int] = None,
) -> dict[str, Any]:
    """Return active or imminent DVR recordings competing for a constrained profile pool."""
    profiles = list(profiles)
    capacity = get_effective_capacity_for_profiles(profiles)
    if capacity <= 0:
        return {"active": None, "upcoming": None, "blocking": False}

    now = now or timezone.now()
    horizon = now + timedelta(seconds=lead_seconds)
    recordings = get_active_or_scheduled_recordings(now=now)

    active_match = None
    upcoming_match = None
    channel_profiles_cache: dict[int, list] = {}
    matching_count = 0

    for rec in recordings:
        if exclude_channel_id is not None and rec.channel_id == exclude_channel_id:
            continue
        rec_start = _normalize_aware(rec.start_time)
        rec_end = _normalize_aware(rec.end_time)
        if rec_start > horizon or rec_end <= now:
            continue

        if not rec.channel_id or not rec.channel:
            continue
        c_profiles = channel_profiles_cache.get(rec.channel_id)
        if c_profiles is None:
            c_profiles = get_channel_profiles(rec.channel)
            channel_profiles_cache[rec.channel_id] = c_profiles
        if not _profiles_share_pool(profiles, c_profiles):
            continue

        matching_count += 1
        info = serialize_conflict_recording(rec, now)
        if recording_has_started(rec, now):
            if active_match is None:
                active_match = info
        else:
            info["starts_in_seconds"] = max(0, int((rec_start - now).total_seconds()))
            if upcoming_match is None:
                upcoming_match = info

    blocking = matching_count >= capacity and (active_match is not None or upcoming_match is not None)
    return {
        "active": active_match,
        "upcoming": upcoming_match,
        "blocking": blocking,
    }


def _active_download_slot_entries(redis_client) -> list[tuple[int, int]]:
    """Return list of (download_id, profile_id) pairs currently holding a slot."""
    if redis_client is None:
        return []
    entries: list[tuple[int, int]] = []
    for raw_key in list(redis_client.scan_iter(f"{DOWNLOAD_SLOT_PREFIX}*")):
        key = raw_key.decode("utf-8") if isinstance(raw_key, (bytes, bytearray)) else str(raw_key)
        raw_val = redis_client.get(raw_key)
        if raw_val is None:
            continue
        try:
            download_id = int(key.removeprefix(DOWNLOAD_SLOT_PREFIX))
            profile_id = int(raw_val.decode("utf-8") if isinstance(raw_val, (bytes, bytearray)) else raw_val)
            entries.append((download_id, profile_id))
        except (TypeError, ValueError):
            continue
    return entries


def find_active_vod_download_for_profiles(profiles: Iterable, redis_client=None) -> Optional[dict[str, Any]]:
    """Return metadata for an active VodDownload holding a slot in the given profiles' pool."""
    from apps.downloads.models import VodDownload
    from apps.m3u.models import M3UAccountProfile
    from core.utils import RedisClient

    if redis_client is None:
        redis_client = RedisClient.get_client()
    entries = _active_download_slot_entries(redis_client)
    if not entries:
        return None

    target_keys = {get_profile_pool_key(p) for p in profiles}
    if not target_keys:
        return None

    profile_map = {
        p.id: p
        for p in M3UAccountProfile.objects.filter(id__in=[pid for _, pid in entries]).select_related("m3u_account")
    }
    for download_id, profile_id in entries:
        prof = profile_map.get(profile_id)
        if prof and get_profile_pool_key(prof) in target_keys:
            row = VodDownload.objects.filter(id=download_id).only("id", "title", "status").first()
            if row and row.status == VodDownload.Status.DOWNLOADING:
                return {"id": row.id, "title": row.title, "profile_id": profile_id}
    return None


def request_vod_download_yield(
    profiles: Iterable,
    redis_client=None,
    wait_seconds: float = 3.0,
) -> bool:
    """Ask any active VodDownload in the same pool to pause and release its slot."""
    from apps.m3u.models import M3UAccountProfile
    from core.utils import RedisClient

    if redis_client is None:
        redis_client = RedisClient.get_client()
    if redis_client is None:
        return False

    profiles = list(profiles)
    entries = _active_download_slot_entries(redis_client)
    if not entries:
        return False

    target_keys = {get_profile_pool_key(p) for p in profiles}
    profile_map = {
        p.id: p
        for p in M3UAccountProfile.objects.filter(id__in=[pid for _, pid in entries]).select_related("m3u_account")
    }
    matching_profile_ids = [
        pid
        for _, pid in entries
        if (prof := profile_map.get(pid)) is not None and get_profile_pool_key(prof) in target_keys
    ]
    if not matching_profile_ids:
        return False

    for pid in set(matching_profile_ids):
        redis_client.set(download_yield_key(pid), "1", ex=DEFAULT_YIELD_TTL_SECONDS)

    deadline = time.monotonic() + max(0.0, wait_seconds)
    while time.monotonic() < deadline:
        remaining = _active_download_slot_entries(redis_client)
        if not any(pid in matching_profile_ids for _, pid in remaining):
            return True
        time.sleep(0.2)
    return not any(pid in matching_profile_ids for _, pid in _active_download_slot_entries(redis_client))


def preempt_playback_for_recording(channel, recording_id: int, redis_client=None) -> dict[str, int]:
    """Ensure a starting DVR recording has a free slot on constrained pools.

    1. Pauses any active VodDownload on the same profile/pool.
    2. If the pool is still full, stops non-DVR Live channels and active VOD
       playback sessions on the same pool and notifies frontends via WebSocket.
    """
    from apps.m3u.models import M3UAccountProfile
    from core.utils import RedisClient, send_websocket_update

    if redis_client is None:
        redis_client = RedisClient.get_client()
    profiles = get_channel_profiles(channel)
    if not profiles or redis_client is None:
        return {"downloads_yielded": 0, "live_stopped": 0, "vod_stopped": 0}

    downloads_yielded = 1 if request_vod_download_yield(profiles, redis_client=redis_client, wait_seconds=3.0) else 0
    live_stopped = 0
    vod_stopped = 0

    constrained = [p for p in profiles if get_profile_capacity(p) > 0]
    if not constrained or any(pool_has_capacity_for_profile(p, redis_client) for p in profiles):
        return {
            "downloads_yielded": downloads_yielded,
            "live_stopped": 0,
            "vod_stopped": 0,
        }

    target_keys = {get_profile_pool_key(p) for p in constrained}

    # 1) Stop active non-recording Live channels sharing the same pool.
    try:
        from apps.channels.models import Channel
        from apps.proxy.live_proxy.services.channel_service import ChannelService

        for meta_key in list(redis_client.scan_iter("live:channel:*:metadata")):
            key_s = meta_key.decode("utf-8") if isinstance(meta_key, (bytes, bytearray)) else str(meta_key)
            parts = key_s.split(":")
            if len(parts) < 4:
                continue
            try:
                ch_id = int(parts[2])
            except ValueError:
                continue
            if ch_id == channel.id:
                continue

            prof_raw, rec_flag = redis_client.hmget(meta_key, "m3u_profile", "recording")
            if str(rec_flag or "0") in ("1", "true", "True"):
                continue
            try:
                pid = int(prof_raw) if prof_raw is not None else None
            except (TypeError, ValueError):
                pid = None
            if pid is None:
                continue
            prof = M3UAccountProfile.objects.filter(id=pid).select_related("m3u_account").first()
            if not prof or get_profile_pool_key(prof) not in target_keys:
                continue

            victim = Channel.objects.filter(id=ch_id).only("id", "uuid").first()
            if victim is None:
                continue
            ChannelService.stop_channel(str(victim.uuid))
            live_stopped += 1
    except Exception as exc:
        logger.warning("Live preemption check failed for recording %s: %s", recording_id, exc)

    # 2) Stop active VOD playback sessions sharing the same pool.
    try:
        from apps.proxy.vod_proxy.multi_worker_connection_manager import get_vod_client_stop_key

        for conn_key in list(redis_client.scan_iter("vod_proxy:connection:*")):
            data = redis_client.hgetall(conn_key) or {}
            decoded = {
                (k.decode("utf-8") if isinstance(k, (bytes, bytearray)) else str(k)): (
                    v.decode("utf-8") if isinstance(v, (bytes, bytearray)) else str(v)
                )
                for k, v in data.items()
            }
            pid_raw = decoded.get("m3u_profile_id")
            client_id = decoded.get("client_id")
            if not pid_raw or not client_id:
                continue
            try:
                pid = int(pid_raw)
            except ValueError:
                continue
            prof = M3UAccountProfile.objects.filter(id=pid).select_related("m3u_account").first()
            if not prof or get_profile_pool_key(prof) not in target_keys:
                continue
            redis_client.setex(get_vod_client_stop_key(client_id), 30, "1")
            vod_stopped += 1
    except Exception as exc:
        logger.warning("VOD preemption check failed for recording %s: %s", recording_id, exc)

    if live_stopped or vod_stopped:
        # Give live/vod proxy generators a moment to detect the stop key & release the slot.
        deadline = time.monotonic() + 2.5
        while time.monotonic() < deadline:
            if any(pool_has_capacity_for_profile(p, redis_client) for p in profiles):
                break
            time.sleep(0.2)
        try:
            send_websocket_update(
                "updates",
                "update",
                {
                    "success": True,
                    "type": "stream_preempted_for_recording",
                    "recording_id": recording_id,
                    "channel_name": channel.name,
                },
            )
        except Exception:
            pass

    return {
        "downloads_yielded": downloads_yielded,
        "live_stopped": live_stopped,
        "vod_stopped": vod_stopped,
    }


def check_playback_conflict(
    content_type: str,
    *,
    channel_id: Optional[int] = None,
    channel_uuid: Optional[str] = None,
    content_uuid: Optional[str] = None,
    now=None,
    lead_seconds: int = VOD_PAUSE_LEAD_SECONDS,
) -> dict[str, Any]:
    """Inspect whether starting Live or VOD playback hits a DVR or download conflict."""
    from apps.channels.models import Channel

    now = now or timezone.now()
    if content_type == "live":
        channel = None
        if channel_id is not None:
            channel = Channel.objects.filter(pk=channel_id).first()
        elif channel_uuid:
            channel = Channel.objects.filter(uuid=channel_uuid).first()
        if channel is None:
            return {
                "has_conflict": False,
                "severity": "ok",
                "active_recording": None,
                "upcoming_recording": None,
                "active_download": None,
                "same_channel_recording": False,
            }
        profiles = get_channel_profiles(channel)
        # Watching the exact channel that is currently being recorded shares its stream.
        same_channel_active = any(
            rec.channel_id == channel.id and recording_has_started(rec, now)
            for rec in get_active_or_scheduled_recordings(now=now)
        )
        if same_channel_active:
            return {
                "has_conflict": False,
                "severity": "ok",
                "active_recording": None,
                "upcoming_recording": None,
                "active_download": None,
                "same_channel_recording": True,
            }
        dvr = find_blocking_dvr_for_profiles(
            profiles, now=now, lead_seconds=lead_seconds, exclude_channel_id=None
        )
    else:
        profiles = get_vod_profiles("movie" if content_type == "movie" else "episode", str(content_uuid))
        dvr = find_blocking_dvr_for_profiles(profiles, now=now, lead_seconds=lead_seconds)

    active_download = find_active_vod_download_for_profiles(profiles)
    active_rec = dvr["active"]
    upcoming_rec = dvr["upcoming"]

    if dvr["blocking"] and active_rec is not None:
        severity = "blocked"
        has_conflict = True
    elif dvr["blocking"] and upcoming_rec is not None:
        severity = "warning"
        has_conflict = True
    elif active_download is not None and get_effective_capacity_for_profiles(profiles) == 1:
        severity = "yield_download"
        has_conflict = True
    else:
        severity = "ok"
        has_conflict = False

    return {
        "has_conflict": has_conflict,
        "severity": severity,
        "active_recording": active_rec,
        "upcoming_recording": upcoming_rec,
        "active_download": active_download,
        "same_channel_recording": False,
    }
