"""DVR non-destructive post-processing: commercial detection/removal and video splitting.

All operations preserve the original full-length recording file (``file_path``).
Final derived clips are written alongside the original file so they are
visible in file managers/cloud sync, while temporary work files and EDLs live
in ``.dvr_<recording_id>_clips/``.
"""
from __future__ import annotations

import json
import logging
import os
import pty
import re
import select
import shutil
import signal
import subprocess
import time
import uuid
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
import threading

logger = logging.getLogger(__name__)

VALID_SPLIT_MODES = frozenset({"none", "quarters", "halves", "duration", "parts"})

_COMSKIP_PROGRESS_PCT_RE = re.compile(r"(\d{1,3})%")
_COMSKIP_FRAMES_RE = re.compile(r"(\d+)\s+frames\b")
_COMSKIP_TIME_RE = re.compile(r"\b(\d+):(\d{2}):(\d{2})\b")
_FFMPEG_BLACK_RE = re.compile(
    r"black_start:(?P<start>[0-9.]+)\s+black_end:(?P<end>[0-9.]+)\s+black_duration:(?P<dur>[0-9.]+)"
)
_FFMPEG_SILENCE_START_RE = re.compile(r"silence_start:\s*(?P<start>[0-9.]+)")
_FFMPEG_SILENCE_END_RE = re.compile(
    r"silence_end:\s*(?P<end>[0-9.]+)\s*\|\s*silence_duration:\s*(?P<dur>[0-9.]+)"
)


@dataclass(frozen=True)
class DetectedBreak:
    """A candidate break/cut point between content segments."""

    raw_start: float
    raw_end: float
    duration: float
    content_pos: float
    raw_midpoint: float
    source: str = "comskip_break"


def clips_dir_for_recording(file_path: str, recording_id: int) -> str:
    """Return the hidden working directory (EDL, logs, temp parts) beside a recording."""
    return os.path.join(os.path.dirname(file_path), f".dvr_{recording_id}_clips")


def clips_output_dir_for_recording(file_path: str) -> str:
    """Return the visible directory where final derived clips are saved."""
    return os.path.dirname(file_path)


def find_existing_edl(file_path: str, recording_id: int) -> str | None:
    """Return an existing non-empty EDL path if fresher than the recording file."""
    stem = os.path.splitext(os.path.basename(file_path))[0]
    clips_dir = clips_dir_for_recording(file_path, recording_id)
    candidates = [
        os.path.join(clips_dir, f"{stem}.edl"),
        f"{os.path.splitext(file_path)[0]}.edl",
    ]
    try:
        src_mtime = os.path.getmtime(file_path)
    except OSError:
        src_mtime = 0.0
    for path in candidates:
        try:
            if os.path.isfile(path) and os.path.getmtime(path) >= src_mtime - 5.0:
                return path
        except OSError:
            continue
    return None


def _parse_fps(rate_str: str | None) -> float:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return 0.0
    try:
        if "/" in rate_str:
            num, den = rate_str.split("/", 1)
            den_f = float(den)
            return float(num) / den_f if den_f > 0 else 0.0
        return float(rate_str)
    except (TypeError, ValueError):
        return 0.0


def probe_media_info(file_path: str) -> dict | None:
    """Return ``{duration, fps, total_frames}`` via ffprobe, or ``None``."""
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration:stream=codec_type,nb_frames,avg_frame_rate,r_frame_rate",
                "-of",
                "json",
                file_path,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=30,
        )
        if proc.returncode != 0:
            return None
        payload = json.loads(proc.stdout or "{}")
    except Exception:
        return None

    try:
        duration = float((payload.get("format") or {}).get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0
    if duration <= 0:
        return None

    fps = 0.0
    total_frames = 0
    for stream in payload.get("streams") or []:
        if stream.get("codec_type") != "video":
            continue
        fps = _parse_fps(stream.get("avg_frame_rate")) or _parse_fps(
            stream.get("r_frame_rate")
        )
        try:
            total_frames = int(stream.get("nb_frames") or 0)
        except (TypeError, ValueError):
            total_frames = 0
        break

    if total_frames <= 0 and fps > 0:
        total_frames = int(duration * fps)

    return {
        "duration": duration,
        "fps": fps,
        "total_frames": total_frames,
    }


def parse_edl_file(edl_path: str, duration: float) -> list[tuple[float, float]]:
    """Parse an EDL file into sorted, merged ``(start, end)`` commercial intervals."""
    raw: list[tuple[float, float]] = []
    try:
        with open(edl_path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                parts = line.strip().split()
                if len(parts) < 2:
                    continue
                try:
                    s = max(0.0, float(parts[0]))
                    e = min(duration, float(parts[1]))
                except ValueError:
                    continue
                if e > s + 0.05:
                    raw.append((s, e))
    except OSError:
        return []

    if not raw:
        return []
    raw.sort()
    merged: list[tuple[float, float]] = [raw[0]]
    for s, e in raw[1:]:
        prev_s, prev_e = merged[-1]
        if s <= prev_e + 0.25:
            merged[-1] = (prev_s, max(prev_e, e))
        else:
            merged.append((s, e))
    return merged


def compute_keep_intervals(
    duration: float, commercials: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    """Invert commercial intervals into kept content intervals within ``[0, duration]``."""
    if duration <= 0:
        return []
    if not commercials:
        return [(0.0, duration)]

    keep: list[tuple[float, float]] = []
    cur = 0.0
    for s, e in commercials:
        s_clamped = max(cur, min(duration, s))
        e_clamped = max(s_clamped, min(duration, e))
        if s_clamped - cur > 0.25:
            keep.append((cur, s_clamped))
        cur = max(cur, e_clamped)
    if duration - cur > 0.25:
        keep.append((cur, duration))
    return keep


def parse_comskip_progress_line(
    line: str, total_frames: int = 0, duration: float = 0.0
) -> float | None:
    """Extract a 0..100 progress percentage from a Comskip status line."""
    if not line:
        return None
    m_pct = _COMSKIP_PROGRESS_PCT_RE.search(line)
    if m_pct:
        try:
            pct = float(m_pct.group(1))
            if 0.0 <= pct <= 100.0:
                return pct
        except ValueError:
            pass
    if total_frames > 0:
        m_frames = _COMSKIP_FRAMES_RE.search(line)
        if m_frames:
            try:
                frames = int(m_frames.group(1))
                return min(100.0, max(0.0, (frames / total_frames) * 100.0))
            except ValueError:
                pass
    if duration > 0:
        m_time = _COMSKIP_TIME_RE.search(line)
        if m_time:
            try:
                hrs, mins, secs = map(int, m_time.groups())
                elapsed = hrs * 3600 + mins * 60 + secs
                return min(100.0, max(0.0, (elapsed / duration) * 100.0))
            except ValueError:
                pass
    return None


def run_comskip_with_progress(
    cmd: list[str],
    total_frames: int = 0,
    duration: float = 0.0,
    on_progress=None,
    cancel_check=None,
) -> subprocess.CompletedProcess:
    """Run Comskip streaming progress via a PTY (with pipe fallback)."""
    exec_cmd = list(cmd)
    if not any(arg.startswith(("--verbose", "-v")) for arg in exec_cmd[1:]):
        exec_cmd.insert(1, "--verbose=1")

    use_pty = True
    master_fd = slave_fd = None
    try:
        master_fd, slave_fd = pty.openpty()
    except OSError:
        use_pty = False

    if use_pty and master_fd is not None and slave_fd is not None:
        proc = subprocess.Popen(
            exec_cmd,
            stdout=slave_fd,
            stderr=slave_fd,
            close_fds=True,
        )
        os.close(slave_fd)
    else:
        proc = subprocess.Popen(
            exec_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
        )

    chunks: list[bytes] = []
    pending = ""
    last_reported_pct = -1.0
    last_emit = 0.0

    def _handle_chunk(raw_bytes: bytes):
        nonlocal pending, last_reported_pct, last_emit
        chunks.append(raw_bytes)
        text = pending + raw_bytes.decode("utf-8", errors="replace")
        parts = re.split(r"[\r\n]+", text)
        pending = parts[-1]
        for line in parts[:-1]:
            pct = parse_comskip_progress_line(
                line, total_frames=total_frames, duration=duration
            )
            if pct is None or on_progress is None:
                continue
            now = time.monotonic()
            if pct > last_reported_pct and (
                pct - last_reported_pct >= 1.0 or now - last_emit >= 1.0 or pct >= 100.0
            ):
                last_reported_pct = pct
                last_emit = now
                on_progress(pct)

    try:
        if use_pty and master_fd is not None:
            while True:
                if cancel_check and cancel_check():
                    proc.terminate()
                    break
                rlist, _, _ = select.select([master_fd], [], [], 0.5)
                if rlist:
                    try:
                        data = os.read(master_fd, 4096)
                    except OSError:
                        break
                    if not data:
                        break
                    _handle_chunk(data)
                elif proc.poll() is not None:
                    # Drain any remaining bytes after exit
                    while True:
                        r2, _, _ = select.select([master_fd], [], [], 0.05)
                        if not r2:
                            break
                        try:
                            data = os.read(master_fd, 4096)
                        except OSError:
                            break
                        if not data:
                            break
                        _handle_chunk(data)
                    break
            os.close(master_fd)
            master_fd = None
        else:
            assert proc.stdout is not None
            while True:
                if cancel_check and cancel_check():
                    proc.terminate()
                    break
                data = proc.stdout.read(1024)
                if not data:
                    break
                _handle_chunk(data)
        returncode = proc.wait()
    finally:
        if master_fd is not None:
            try:
                os.close(master_fd)
            except OSError:
                pass

    if pending:
        pct = parse_comskip_progress_line(
            pending, total_frames=total_frames, duration=duration
        )
        if pct is not None and on_progress is not None and pct > last_reported_pct:
            on_progress(pct)

    full_output = b"".join(chunks).decode("utf-8", errors="replace")
    return subprocess.CompletedProcess(exec_cmd, returncode, full_output, full_output)


def run_ffmpeg_with_progress(
    cmd: list[str],
    expected_duration: float,
    on_progress=None,
    cancel_check=None,
) -> subprocess.CompletedProcess:
    """Run an FFmpeg command with ``-progress pipe:1`` and report 0.0..1.0 fraction."""
    exec_cmd = list(cmd)
    # Inject -progress pipe:1 -nostats right after binary (and -y if present)
    insert_at = 2 if len(exec_cmd) > 1 and exec_cmd[1] == "-y" else 1
    exec_cmd[insert_at:insert_at] = ["-progress", "pipe:1", "-nostats"]

    proc = subprocess.Popen(
        exec_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        bufsize=1,
    )
    last_frac = -1.0
    last_emit = 0.0

    # Drain stderr continuously on a background thread; FFmpeg can emit megabytes
    # of timestamp/packet warnings (e.g. Non-monotonic DTS) that otherwise fill
    # the OS pipe buffer and deadlock stdout progress reads.
    stderr_tail: deque[str] = deque(maxlen=250)

    def _drain_stderr():
        if proc.stderr is None:
            return
        try:
            for err_line in proc.stderr:
                stderr_tail.append(err_line)
        except Exception:
            pass

    stderr_thread = threading.Thread(
        target=_drain_stderr, name="ffmpeg-stderr-drain", daemon=True
    )
    stderr_thread.start()

    def _handle_progress_line(raw_line: str):
        nonlocal last_frac, last_emit
        line = raw_line.strip()
        if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
            val_str = line.split("=", 1)[1].strip()
            try:
                us = int(val_str)
            except ValueError:
                return
            if expected_duration > 0 and us >= 0:
                frac = min(1.0, max(0.0, (us / 1_000_000.0) / expected_duration))
                now = time.monotonic()
                if on_progress and (
                    frac - last_frac >= 0.02 or now - last_emit >= 0.8 or frac >= 1.0
                ):
                    last_frac = frac
                    last_emit = now
                    on_progress(frac)
        elif line == "progress=end" and on_progress and last_frac < 1.0:
            last_frac = 1.0
            on_progress(1.0)

    cancelled = False
    try:
        assert proc.stdout is not None
        stdout_fd = None
        try:
            candidate_fd = proc.stdout.fileno()
            if isinstance(candidate_fd, int):
                stdout_fd = candidate_fd
        except (AttributeError, OSError, ValueError):
            stdout_fd = None

        if stdout_fd is not None:
            pending = ""
            while True:
                if cancel_check and cancel_check():
                    cancelled = True
                    proc.terminate()
                    break
                rlist, _, _ = select.select([stdout_fd], [], [], 0.5)
                if not rlist:
                    if proc.poll() is not None:
                        break
                    continue
                chunk = os.read(stdout_fd, 4096)
                if not chunk:
                    break
                text = pending + chunk.decode("utf-8", errors="replace")
                parts = text.splitlines(keepends=False)
                if text.endswith(("\n", "\r")):
                    pending = ""
                else:
                    pending = parts.pop() if parts else ""
                for part in parts:
                    _handle_progress_line(part)
            if pending and not cancelled:
                _handle_progress_line(pending)
        else:
            for line in proc.stdout:
                if cancel_check and cancel_check():
                    cancelled = True
                    proc.terminate()
                    break
                _handle_progress_line(line)

        if cancelled:
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        rc = proc.wait()
    finally:
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass
        stderr_thread.join(timeout=2.0)

    stderr = "".join(stderr_tail)
    if rc == 0 and on_progress and last_frac < 1.0:
        on_progress(1.0)
    return subprocess.CompletedProcess(exec_cmd, rc, "", stderr)


def build_breaks_from_keep(
    keep_intervals: list[tuple[float, float]], remove_ads: bool
) -> list[DetectedBreak]:
    """Build candidate break markers from the gaps between kept segments."""
    if len(keep_intervals) < 2:
        return []
    breaks: list[DetectedBreak] = []
    cum_content = 0.0
    for idx in range(len(keep_intervals) - 1):
        k_start, k_end = keep_intervals[idx]
        next_start, _next_end = keep_intervals[idx + 1]
        cum_content += max(0.0, k_end - k_start)
        gap_dur = max(0.0, next_start - k_end)
        if gap_dur <= 0.25:
            continue
        midpoint = (k_end + next_start) / 2.0
        breaks.append(
            DetectedBreak(
                raw_start=k_end,
                raw_end=next_start,
                duration=gap_dur,
                content_pos=cum_content if remove_ads else midpoint,
                raw_midpoint=midpoint,
                source="comskip_break",
            )
        )
    return breaks


def _raw_time_for_content_pos(
    keep_intervals: list[tuple[float, float]], content_pos: float
) -> float:
    """Map a position on the concatenated content timeline back to raw source time."""
    if not keep_intervals:
        return max(0.0, content_pos)
    remaining = max(0.0, content_pos)
    for s, e in keep_intervals:
        seg_len = max(0.0, e - s)
        if remaining <= seg_len:
            return s + remaining
        remaining -= seg_len
    return keep_intervals[-1][1]


def _content_pos_for_raw_time(
    keep_intervals: list[tuple[float, float]], raw_time: float
) -> float:
    """Map a raw source timestamp onto the concatenated content timeline."""
    pos = 0.0
    for s, e in keep_intervals:
        if raw_time <= s:
            return pos
        if raw_time <= e:
            return pos + (raw_time - s)
        pos += max(0.0, e - s)
    return pos


def detect_window_av_break(
    file_path: str,
    window_start: float,
    window_end: float,
    target_raw: float,
) -> float | None:
    """Scan a short window with FFmpeg silence+black detect and return best raw break time."""
    dur = window_end - window_start
    if dur <= 5.0:
        return None
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-ss",
        f"{max(0.0, window_start):.3f}",
        "-t",
        f"{dur:.3f}",
        "-i",
        file_path,
        "-vf",
        "blackdetect=d=0.4:pix_th=0.12",
        "-af",
        "silencedetect=n=-35dB:d=0.6",
        "-f",
        "null",
        "-",
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            timeout=90,
        )
    except Exception:
        return None

    stderr = proc.stderr or ""
    candidates: list[tuple[float, float]] = []
    for match in _FFMPEG_BLACK_RE.finditer(stderr):
        s = window_start + float(match.group("start"))
        e = window_start + float(match.group("end"))
        b_dur = float(match.group("dur"))
        candidates.append(((s + e) / 2.0, b_dur * 2.0))
    for match in _FFMPEG_SILENCE_END_RE.finditer(stderr):
        e = window_start + float(match.group("end"))
        s_dur = float(match.group("dur"))
        mid = e - (s_dur / 2.0)
        candidates.append((mid, s_dur))

    if not candidates:
        return None

    half_win = dur / 2.0
    best_time = None
    best_score = -1.0
    for mid, weight in candidates:
        closeness = max(0.1, 1.0 - 0.7 * abs(mid - target_raw) / max(1.0, half_win))
        score = weight * closeness
        if score > best_score:
            best_score = score
            best_time = mid
    return best_time


def _pick_best_break(
    breaks: list[DetectedBreak],
    win_start: float,
    win_end: float,
    target: float,
    min_gap: float = 15.0,
) -> DetectedBreak | None:
    half_span = max(1.0, (win_end - win_start) / 2.0)
    best: DetectedBreak | None = None
    best_score = -1.0
    for br in breaks:
        if br.content_pos < win_start or br.content_pos > win_end:
            continue
        if br.duration < min_gap:
            continue
        closeness = max(0.2, 1.0 - 0.6 * abs(br.content_pos - target) / half_span)
        score = br.duration * closeness
        if score > best_score:
            best_score = score
            best = br
    return best


def detect_period_boundaries(
    duration: float,
    keep_intervals: list[tuple[float, float]],
    split_mode: str,
    remove_ads: bool,
    file_path: str | None = None,
    av_probe_fn=None,
) -> tuple[list[float], list[dict]]:
    """Compute break boundaries on the active timeline for ``quarters`` or ``halves``.

    Returns ``(boundaries, break_metadata)`` where ``boundaries`` are strictly
    increasing positions on the active timeline (concatenated ``keep_intervals``
    when ``remove_ads`` is True, or raw source timeline otherwise).
    """
    timeline_total = (
        sum(max(0.0, e - s) for s, e in keep_intervals)
        if remove_ads
        else duration
    )
    if timeline_total <= 0:
        return [], []

    breaks = build_breaks_from_keep(keep_intervals, remove_ads=remove_ads)
    probe_av = av_probe_fn or detect_window_av_break

    def _resolve_break(
        label: str,
        win_start: float,
        win_end: float,
        target: float,
        halftime: bool = False,
    ) -> tuple[float, dict]:
        chosen = _pick_best_break(breaks, win_start, win_end, target)
        if chosen is not None:
            src = "comskip_halftime" if halftime else "comskip_break"
            return chosen.content_pos, {
                "label": label,
                "position_sec": round(chosen.content_pos, 2),
                "raw_time_sec": round(chosen.raw_midpoint, 2),
                "break_duration_sec": round(chosen.duration, 2),
                "source": src,
            }

        if file_path:
            raw_target = (
                _raw_time_for_content_pos(keep_intervals, target)
                if remove_ads
                else target
            )
            scan_half = min(480.0, max(120.0, (win_end - win_start) * 0.45))
            raw_win_s = max(0.0, raw_target - scan_half)
            raw_win_e = min(duration, raw_target + scan_half)
            raw_hit = probe_av(file_path, raw_win_s, raw_win_e, raw_target)
            if raw_hit is not None:
                pos = (
                    _content_pos_for_raw_time(keep_intervals, raw_hit)
                    if remove_ads
                    else raw_hit
                )
                if win_start <= pos <= win_end:
                    return pos, {
                        "label": label,
                        "position_sec": round(pos, 2),
                        "raw_time_sec": round(raw_hit, 2),
                        "break_duration_sec": 0.0,
                        "source": "audio_black_detect",
                    }

        raw_fb = (
            _raw_time_for_content_pos(keep_intervals, target)
            if remove_ads
            else target
        )
        return target, {
            "label": label,
            "position_sec": round(target, 2),
            "raw_time_sec": round(raw_fb, 2),
            "break_duration_sec": 0.0,
            "source": "time_fallback",
        }

    # First locate halftime around the middle of the broadcast
    ht_pos, ht_meta = _resolve_break(
        "Halftime",
        timeline_total * 0.35,
        timeline_total * 0.65,
        timeline_total * 0.50,
        halftime=True,
    )

    if split_mode == "halves":
        return [ht_pos], [ht_meta]

    # Locate Q1/Q2 in the first half and Q3/Q4 in the second half
    q1_target = ht_pos * 0.50
    q1_pos, q1_meta = _resolve_break(
        "End of Q1",
        ht_pos * 0.20,
        ht_pos * 0.85,
        q1_target,
        halftime=False,
    )

    second_half = max(1.0, timeline_total - ht_pos)
    q3_target = ht_pos + second_half * 0.50
    q3_pos, q3_meta = _resolve_break(
        "End of Q3",
        ht_pos + second_half * 0.15,
        ht_pos + second_half * 0.85,
        q3_target,
        halftime=False,
    )

    return [q1_pos, ht_pos, q3_pos], [q1_meta, ht_meta, q3_meta]


def slice_intervals_by_boundaries(
    intervals: list[tuple[float, float]],
    boundaries: list[float],
    timeline_is_concatenated: bool = True,
) -> list[list[tuple[float, float]]]:
    """Partition ``intervals`` into ``len(boundaries) + 1`` groups of raw ``(start, end)`` pairs.

    When ``timeline_is_concatenated`` is True, ``boundaries`` represent cumulative
    duration across ``intervals``; otherwise they represent raw timestamps.
    """
    if not intervals:
        return [[] for _ in range(len(boundaries) + 1)]

    sorted_bounds = sorted(b for b in boundaries if b > 0)
    buckets: list[list[tuple[float, float]]] = [[] for _ in range(len(sorted_bounds) + 1)]

    if not timeline_is_concatenated:
        for s, e in intervals:
            cur_s = s
            for idx, b in enumerate(sorted_bounds):
                if cur_s >= e:
                    break
                if b <= cur_s:
                    continue
                if b < e:
                    if b - cur_s > 0.05:
                        buckets[idx].append((cur_s, b))
                    cur_s = b
            if e - cur_s > 0.05:
                # Find the bucket where cur_s lands
                target_idx = sum(1 for b in sorted_bounds if cur_s >= b - 1e-6)
                buckets[target_idx].append((cur_s, e))
        return buckets

    cum = 0.0
    for s, e in intervals:
        seg_len = max(0.0, e - s)
        if seg_len <= 0.05:
            continue
        seg_pos_start = cum
        seg_pos_end = cum + seg_len
        cur_raw = s
        cur_pos = seg_pos_start

        for idx, b in enumerate(sorted_bounds):
            if b <= cur_pos + 1e-6:
                continue
            if b < seg_pos_end - 1e-6:
                delta = b - cur_pos
                if delta > 0.05:
                    buckets[idx].append((cur_raw, cur_raw + delta))
                cur_raw += delta
                cur_pos = b

        if seg_pos_end - cur_pos > 0.05:
            target_idx = sum(1 for b in sorted_bounds if cur_pos >= b - 1e-6)
            buckets[target_idx].append((cur_raw, e))
        cum = seg_pos_end

    return buckets


def build_split_plan(
    duration: float,
    keep_intervals: list[tuple[float, float]],
    split_mode: str,
    remove_ads: bool,
    keep_no_ads_full: bool = False,
    part_minutes: float = 30.0,
    part_count: int = 4,
    file_path: str | None = None,
    av_probe_fn=None,
) -> tuple[list[dict], list[dict]]:
    """Return ``(clip_specs, detected_breaks)`` describing every output clip to render."""
    if split_mode not in VALID_SPLIT_MODES:
        raise ValueError(f"Unsupported split_mode: {split_mode}")

    active_intervals = keep_intervals if remove_ads else [(0.0, duration)]
    timeline_total = sum(max(0.0, e - s) for s, e in active_intervals)
    if timeline_total <= 0.5:
        return [], []

    specs: list[dict] = []
    detected_breaks: list[dict] = []

    if split_mode == "none":
        if remove_ads:
            specs.append(
                {
                    "label": "No Ads",
                    "kind": "no_ads",
                    "suffix": "No Ads",
                    "intervals": active_intervals,
                    "ads_removed": True,
                }
            )
        return specs, detected_breaks

    if split_mode in ("quarters", "halves"):
        boundaries, detected_breaks = detect_period_boundaries(
            duration=duration,
            keep_intervals=active_intervals,
            split_mode=split_mode,
            remove_ads=remove_ads,
            file_path=file_path,
            av_probe_fn=av_probe_fn,
        )
        buckets = slice_intervals_by_boundaries(
            active_intervals,
            boundaries,
            timeline_is_concatenated=remove_ads,
        )
        labels = (
            ["Q1", "Q2", "Q3", "Q4"]
            if split_mode == "quarters"
            else ["1st Half", "2nd Half"]
        )
        kind = "quarter" if split_mode == "quarters" else "half"
        for idx, (label, segs) in enumerate(zip(labels, buckets)):
            if not segs:
                continue
            b_source = (
                detected_breaks[idx]["source"]
                if idx < len(detected_breaks)
                else (detected_breaks[-1]["source"] if detected_breaks else None)
            )
            specs.append(
                {
                    "label": label,
                    "kind": kind,
                    "suffix": label,
                    "intervals": segs,
                    "ads_removed": bool(remove_ads),
                    "boundary_source": b_source,
                }
            )
    elif split_mode == "duration":
        chunk_sec = max(60.0, float(part_minutes or 30.0) * 60.0)
        boundaries = []
        pos = chunk_sec
        while pos < timeline_total - 5.0:
            boundaries.append(pos)
            pos += chunk_sec
        buckets = slice_intervals_by_boundaries(
            active_intervals,
            boundaries,
            timeline_is_concatenated=remove_ads,
        )
        for idx, segs in enumerate(buckets, start=1):
            if not segs:
                continue
            specs.append(
                {
                    "label": f"Part {idx}",
                    "kind": "part",
                    "suffix": f"Part {idx:02d}",
                    "intervals": segs,
                    "ads_removed": bool(remove_ads),
                }
            )
    elif split_mode == "parts":
        count = max(2, min(20, int(part_count or 4)))
        step = timeline_total / count
        boundaries = [step * i for i in range(1, count)]
        buckets = slice_intervals_by_boundaries(
            active_intervals,
            boundaries,
            timeline_is_concatenated=remove_ads,
        )
        for idx, segs in enumerate(buckets, start=1):
            if not segs:
                continue
            specs.append(
                {
                    "label": f"Part {idx}",
                    "kind": "part",
                    "suffix": f"Part {idx:02d}",
                    "intervals": segs,
                    "ads_removed": bool(remove_ads),
                }
            )

    if remove_ads and keep_no_ads_full and specs:
        specs.insert(
            0,
            {
                "label": "No Ads",
                "kind": "no_ads",
                "suffix": "No Ads",
                "intervals": active_intervals,
                "ads_removed": True,
            },
        )

    return specs, detected_breaks


def _sanitize_filename_part(name: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|]+', "-", name).strip()
    return cleaned or "clip"


def _render_clip_from_intervals(
    source_path: str,
    intervals: list[tuple[float, float]],
    output_path: str,
    workdir: str,
    on_fraction=None,
    cancel_check=None,
) -> bool:
    """Cut and (if needed) concatenate ``intervals`` from ``source_path`` into ``output_path``."""
    valid = [(s, e) for s, e in intervals if e - s > 0.05]
    if not valid:
        return False

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    total_dur = sum(e - s for s, e in valid)

    if len(valid) == 1:
        s, e = valid[0]
        dur = e - s
        cmd = [
            "ffmpeg",
            "-y",
            "-ss",
            f"{s:.3f}",
            "-i",
            source_path,
            "-t",
            f"{dur:.3f}",
            "-map",
            "0:v?",
            "-map",
            "0:a?",
            "-c",
            "copy",
            "-avoid_negative_ts",
            "make_zero",
            output_path,
        ]
        res = run_ffmpeg_with_progress(
            cmd,
            expected_duration=dur,
            on_progress=on_fraction,
            cancel_check=cancel_check,
        )
        if res.returncode != 0:
            raise RuntimeError(
                f"ffmpeg cut failed (rc={res.returncode}): {(res.stderr or '')[-400:]}"
            )
        return os.path.exists(output_path) and os.path.getsize(output_path) > 0

    temp_tag = uuid.uuid4().hex[:8]
    temp_parts: list[str] = []
    list_path = os.path.join(workdir, f".concat_{temp_tag}.txt")
    try:
        done_dur = 0.0
        for idx, (s, e) in enumerate(valid):
            if cancel_check and cancel_check():
                raise RuntimeError("cancelled")
            dur = e - s
            seg_path = os.path.join(workdir, f".part_{temp_tag}_{idx:03d}.mkv")
            cmd = [
                "ffmpeg",
                "-y",
                "-ss",
                f"{s:.3f}",
                "-i",
                source_path,
                "-t",
                f"{dur:.3f}",
                "-map",
                "0:v?",
                "-map",
                "0:a?",
                "-c",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                seg_path,
            ]

            def _sub_progress(frac, base=done_dur, seg_d=dur):
                if on_fraction and total_dur > 0:
                    # Reserve 90% for segment cutting, 10% for final concat
                    overall = ((base + frac * seg_d) / total_dur) * 0.90
                    on_fraction(min(0.90, overall))

            res = run_ffmpeg_with_progress(
                cmd,
                expected_duration=dur,
                on_progress=_sub_progress,
                cancel_check=cancel_check,
            )
            if res.returncode != 0:
                raise RuntimeError(
                    f"ffmpeg segment cut failed (rc={res.returncode}): {(res.stderr or '')[-400:]}"
                )
            temp_parts.append(seg_path)
            done_dur += dur

        with open(list_path, "w", encoding="utf-8") as lf:
            for pth in temp_parts:
                escaped = pth.replace("'", "'\\''")
                lf.write(f"file '{escaped}'\n")

        concat_cmd = [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            list_path,
            "-c",
            "copy",
            output_path,
        ]

        def _concat_progress(frac):
            if on_fraction:
                on_fraction(min(1.0, 0.90 + frac * 0.10))

        res = run_ffmpeg_with_progress(
            concat_cmd,
            expected_duration=total_dur,
            on_progress=_concat_progress,
            cancel_check=cancel_check,
        )
        if res.returncode != 0:
            raise RuntimeError(
                f"ffmpeg concat failed (rc={res.returncode}): {(res.stderr or '')[-400:]}"
            )
        return os.path.exists(output_path) and os.path.getsize(output_path) > 0
    finally:
        for pth in temp_parts:
            try:
                if os.path.exists(pth):
                    os.remove(pth)
            except OSError:
                pass
        try:
            if os.path.exists(list_path):
                os.remove(list_path)
        except OSError:
            pass


def _select_comskip_ini() -> str | None:
    from core.models import CoreSettings

    ini_candidates: list[str] = []
    try:
        custom_ini = CoreSettings.get_dvr_comskip_custom_path()
        if custom_ini:
            ini_candidates.append(custom_ini)
    except Exception:
        pass
    ini_candidates.extend(["/etc/comskip/comskip.ini", "/app/docker/comskip.ini"])
    for ini_path in ini_candidates:
        if ini_path and os.path.exists(ini_path):
            return ini_path
    return None


def _run_or_reuse_comskip(
    file_path: str,
    recording_id: int,
    media_info: dict,
    clips_dir: str,
    emit_progress,
    pct_start: float,
    pct_end: float,
    cancel_check=None,
    force_rescan: bool = False,
) -> dict:
    """Run Comskip (or reuse a fresh EDL) and return ``{status, edl_path, commercials, ini_path, ...}``."""
    from core.models import CoreSettings
    from apps.channels.tasks import _comskip_hw_accel_flag

    if not force_rescan:
        existing_edl = find_existing_edl(file_path, recording_id)
        if existing_edl:
            commercials = parse_edl_file(existing_edl, media_info["duration"])
            emit_progress(pct_end, "analyzing_ads", "Reused existing ad detection")
            return {
                "status": "ok",
                "edl_path": existing_edl,
                "commercials": commercials,
                "ini_path": None,
                "reused": True,
            }

    comskip_bin = shutil.which("comskip")
    if not comskip_bin:
        return {"status": "missing", "reason": "comskip_not_installed", "commercials": []}

    os.makedirs(clips_dir, exist_ok=True)
    hw_flag = _comskip_hw_accel_flag(CoreSettings.get_dvr_comskip_hw_accel())
    cmd = [comskip_bin, "--threads=1", "--verbose=1", "--output", clips_dir]
    if hw_flag:
        cmd.insert(1, hw_flag)
    selected_ini = _select_comskip_ini()
    if selected_ini:
        cmd.append(f"--ini={selected_ini}")
    cmd.append(file_path)

    emit_progress(pct_start, "analyzing_ads", "Analyzing commercials...")

    def _on_comskip_pct(raw_pct: float):
        mapped = pct_start + (raw_pct / 100.0) * (pct_end - pct_start)
        emit_progress(mapped, "analyzing_ads", f"Analyzing commercials ({int(round(raw_pct))}%)")

    result = run_comskip_with_progress(
        cmd,
        total_frames=media_info.get("total_frames", 0),
        duration=media_info.get("duration", 0.0),
        on_progress=_on_comskip_pct,
        cancel_check=cancel_check,
    )

    if cancel_check and cancel_check():
        return {"status": "cancelled", "commercials": []}

    if result.returncode == 1:
        emit_progress(pct_end, "analyzing_ads", "No commercials detected")
        return {
            "status": "no_commercials",
            "edl_path": None,
            "commercials": [],
            "ini_path": selected_ini,
        }

    if result.returncode != 0:
        stderr_tail = (result.stderr or "").strip().splitlines()[-5:]
        detail = {
            "status": "error",
            "reason": "comskip_failed",
            "returncode": result.returncode,
            "commercials": [],
        }
        if result.returncode < 0:
            try:
                detail["signal"] = signal.Signals(-result.returncode).name
            except Exception:
                detail["signal"] = f"signal_{-result.returncode}"
        if stderr_tail:
            detail["stderr"] = "\n".join(stderr_tail)
        if selected_ini:
            detail["ini_path"] = selected_ini
        return detail

    stem = os.path.splitext(os.path.basename(file_path))[0]
    edl_path = os.path.join(clips_dir, f"{stem}.edl")
    if not os.path.exists(edl_path):
        return {
            "status": "error",
            "reason": "edl_not_found",
            "commercials": [],
            "ini_path": selected_ini,
        }

    commercials = parse_edl_file(edl_path, media_info["duration"])
    emit_progress(pct_end, "analyzing_ads", "Commercial analysis finished")
    return {
        "status": "ok",
        "edl_path": edl_path,
        "commercials": commercials,
        "ini_path": selected_ini,
    }


def _acquire_recording_process_lock(recording_id: int):
    try:
        from core.utils import RedisClient

        r = RedisClient.get_client()
        if r is None:
            return None, None
        key = f"dvr:recording_process:{recording_id}"
        token = uuid.uuid4().hex
        if r.set(key, token, nx=True, ex=6 * 3600):
            return r, (key, token)
        return r, False
    except Exception:
        return None, None


def _release_recording_process_lock(redis_client, lock_info):
    if redis_client is None or not lock_info:
        return
    key, token = lock_info
    try:
        current = redis_client.get(key)
        if isinstance(current, bytes):
            current = current.decode("utf-8", errors="replace")
        if current == token:
            redis_client.delete(key)
    except Exception:
        pass


def is_recording_processing_active(recording_id: int, custom_properties: dict | None) -> bool:
    """Return True if a processing job is genuinely active for ``recording_id``.

    Cross-checks the Redis process lock when available so a stale
    ``processing_job.status == "running"`` left behind by a crashed worker or
    container restart does not permanently block retries.
    """
    job = (custom_properties or {}).get("processing_job") or {}
    if job.get("status") != "running":
        return False

    try:
        from core.utils import RedisClient

        r = RedisClient.get_client()
        if r is not None:
            return bool(r.exists(f"dvr:recording_process:{recording_id}"))
    except Exception:
        pass

    updated_at = job.get("updated_at")
    if isinstance(updated_at, str) and updated_at:
        try:
            ts = datetime.fromisoformat(updated_at)
            if ts.tzinfo is None:
                ts = ts.replace(tzinfo=timezone.utc)
            age = (datetime.now(timezone.utc) - ts).total_seconds()
            return age < 6 * 3600
        except ValueError:
            pass
    return True


def process_recording_media(
    recording_id: int,
    *,
    remove_ads: bool = True,
    keep_no_ads_full: bool = False,
    split_mode: str = "none",
    part_minutes: float = 30.0,
    part_count: int = 4,
    delete_original: bool = False,
    ws_event_type: str = "recording_process_status",
    respect_comskip_mark_mode: bool = False,
    force_rescan_ads: bool = False,
) -> str:
    """Execute non-destructive ad removal and/or splitting on a finished DVR recording.

    The original ``file_path`` is ALWAYS kept intact.
    """
    from django.db import DatabaseError
    from core.models import CoreSettings
    from apps.channels.models import Recording

    if split_mode not in VALID_SPLIT_MODES:
        raise ValueError(f"Unsupported split_mode: {split_mode}")

    try:
        rec = Recording.objects.get(id=recording_id)
    except Recording.DoesNotExist:
        return "not_found"

    cp = rec.custom_properties.copy() if isinstance(rec.custom_properties, dict) else {}
    file_path = cp.get("file_path")
    if not file_path or not os.path.exists(file_path):
        return "no_file"

    redis_client, lock_info = _acquire_recording_process_lock(recording_id)
    if lock_info is False:
        return "already_running"

    title = (cp.get("program") or {}).get("title") or os.path.basename(file_path)

    def _is_cancelled() -> bool:
        return not Recording.objects.filter(id=recording_id).exists()

    def _persist_cp():
        try:
            Recording.objects.filter(pk=recording_id).update(custom_properties=cp)
            return True
        except DatabaseError as err:
            logger.warning("Failed to persist processing status for recording %s: %s", recording_id, err)
            return False
        except Exception as err:
            logger.warning("Unexpected error persisting recording %s: %s", recording_id, err)
            return False

    def _ws(status: str, extra: dict | None = None):
        try:
            from core.utils import send_websocket_update

            payload = {
                "success": True,
                "type": ws_event_type,
                "status": status,
                "recording_id": recording_id,
                "title": title,
            }
            if extra:
                payload.update(extra)
            send_websocket_update("updates", "update", payload)
        except Exception:
            pass

    last_db_save = 0.0
    last_ws_pct = -1

    def _emit_progress(percent: float, stage: str, detail: str = ""):
        nonlocal last_db_save, last_ws_pct
        pct_int = max(0, min(100, int(round(percent))))
        now = time.monotonic()

        job_state = {
            "status": "running",
            "task": "comskip" if ws_event_type == "comskip_status" else "split",
            "stage": stage,
            "percent": pct_int,
            "detail": detail,
            "split_mode": split_mode,
            "remove_ads": bool(remove_ads),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        cp["processing_job"] = job_state
        if ws_event_type == "comskip_status":
            comskip_state = dict(cp.get("comskip") or {})
            comskip_state.update(
                {"status": "running", "progress": pct_int, "stage": stage, "detail": detail}
            )
            cp["comskip"] = comskip_state

        if pct_int != last_ws_pct or (now - last_db_save) >= 1.5:
            last_ws_pct = pct_int
            _ws(
                "progress",
                {
                    "percent": pct_int,
                    "stage": stage,
                    "detail": detail,
                    "split_mode": split_mode,
                },
            )
        if now - last_db_save >= 3.0 or pct_int in (0, 100):
            last_db_save = now
            _persist_cp()

    try:
        _ws(
            "started",
            {
                "percent": 0,
                "stage": "probing",
                "detail": "Preparing video...",
                "split_mode": split_mode,
            },
        )
        _emit_progress(0, "probing", "Inspecting recording...")

        media_info = probe_media_info(file_path)
        if not media_info:
            cp["processing_job"] = {
                "status": "error",
                "stage": "error",
                "percent": 0,
                "reason": "duration_unknown",
            }
            if ws_event_type == "comskip_status":
                cp["comskip"] = {"status": "error", "reason": "duration_unknown"}
            _persist_cp()
            _ws("error", {"reason": "duration_unknown"})
            return "no_duration"

        duration = media_info["duration"]
        clips_dir = clips_dir_for_recording(file_path, recording_id)
        os.makedirs(clips_dir, exist_ok=True)

        need_comskip = bool(remove_ads or split_mode in ("quarters", "halves"))
        comskip_mode = CoreSettings.get_dvr_comskip_mode()
        mark_only = bool(respect_comskip_mark_mode and split_mode == "none" and comskip_mode == "mark")

        commercials: list[tuple[float, float]] = []
        selected_ini: str | None = None
        edl_path: str | None = None

        if need_comskip:
            comskip_end_pct = 100.0 if mark_only else (65.0 if split_mode != "none" else 60.0)
            comskip_res = _run_or_reuse_comskip(
                file_path=file_path,
                recording_id=recording_id,
                media_info=media_info,
                clips_dir=clips_dir,
                emit_progress=_emit_progress,
                pct_start=2.0,
                pct_end=comskip_end_pct,
                cancel_check=_is_cancelled,
                force_rescan=force_rescan_ads,
            )
            if comskip_res["status"] == "cancelled":
                return "cancelled"

            selected_ini = comskip_res.get("ini_path")
            edl_path = comskip_res.get("edl_path")
            commercials = comskip_res.get("commercials") or []

            if comskip_res["status"] == "missing":
                if split_mode == "none":
                    cp["comskip"] = {"status": "skipped", "reason": "comskip_not_installed"}
                    cp["processing_job"] = {"status": "skipped", "percent": 100, "reason": "comskip_not_installed"}
                    _persist_cp()
                    _ws("skipped", {"reason": "comskip_not_installed"})
                    return "comskip_missing"
                # Split requested without comskip installed: continue with fallback detection
                logger.warning("Comskip not installed; falling back to A/V & proportional split for recording %s", recording_id)
            elif comskip_res["status"] == "error":
                if split_mode == "none":
                    err_detail = {
                        k: v for k, v in comskip_res.items() if k != "commercials"
                    }
                    cp["comskip"] = err_detail
                    cp["processing_job"] = {"status": "error", "percent": 0, **err_detail}
                    _persist_cp()
                    _ws("error", {"reason": err_detail.get("reason", "comskip_failed")})
                    return "comskip_failed"
                logger.warning("Comskip failed during split for recording %s; using fallback detection", recording_id)

        ad_seconds = sum(e - s for s, e in commercials)
        has_commercials = bool(commercials and ad_seconds > 0.5)

        if split_mode == "none" and not has_commercials:
            cp["comskip"] = {
                "status": "completed",
                "skipped": True,
                "progress": 100,
                **({"edl": os.path.basename(edl_path)} if edl_path else {}),
                **({"ini_path": selected_ini} if selected_ini else {}),
            }
            cp["processing_job"] = {
                "status": "skipped",
                "stage": "completed",
                "percent": 100,
                "reason": "no_commercials_detected",
            }
            _persist_cp()
            _ws("skipped", {"reason": "no_commercials_detected", "commercials": 0})
            return "no_commercials"

        if mark_only:
            cp["comskip"] = {
                "status": "completed",
                "mode": "mark",
                "progress": 100,
                "edl": os.path.basename(edl_path) if edl_path else None,
                "commercials": len(commercials),
                **({"ini_path": selected_ini} if selected_ini else {}),
            }
            cp["processing_job"] = {
                "status": "completed",
                "stage": "completed",
                "percent": 100,
            }
            _persist_cp()
            _ws("completed", {"commercials": len(commercials), "mode": "mark", "percent": 100})
            return "ok"

        keep_intervals = (
            compute_keep_intervals(duration, commercials)
            if (remove_ads and has_commercials)
            else [(0.0, duration)]
        )

        if split_mode in ("quarters", "halves"):
            _emit_progress(
                68.0 if need_comskip else 5.0,
                "detecting_breaks",
                "Detecting commercial & halftime breaks...",
            )

        clip_specs, detected_breaks = build_split_plan(
            duration=duration,
            keep_intervals=keep_intervals,
            split_mode=split_mode,
            remove_ads=bool(remove_ads and has_commercials),
            keep_no_ads_full=keep_no_ads_full,
            part_minutes=part_minutes,
            part_count=part_count,
            file_path=file_path,
        )

        if not clip_specs:
            cp["processing_job"] = {
                "status": "skipped",
                "stage": "completed",
                "percent": 100,
                "reason": "no_segments",
            }
            _persist_cp()
            _ws("skipped", {"reason": "no_segments"})
            return "no_segments"

        cut_start_pct = 70.0 if need_comskip else 10.0
        total_out_dur = sum(
            sum(e - s for s, e in spec["intervals"]) for spec in clip_specs
        ) or 1.0
        done_out_dur = 0.0

        stem = os.path.splitext(os.path.basename(file_path))[0]
        output_dir = clips_output_dir_for_recording(file_path)
        os.makedirs(output_dir, exist_ok=True)
        new_clips: list[dict] = []
        created_kinds = {spec["kind"] for spec in clip_specs}

        # Replace previously generated clips of the same kind(s) so re-running is clean
        existing_clips = [
            c for c in (cp.get("derived_clips") or []) if isinstance(c, dict)
        ]
        kept_existing: list[dict] = []
        for old_clip in existing_clips:
            if old_clip.get("kind") in created_kinds:
                old_path = old_clip.get("file_path")
                if old_path and os.path.exists(old_path) and os.path.abspath(old_path) != os.path.abspath(file_path):
                    try:
                        os.remove(old_path)
                    except OSError:
                        pass
            else:
                kept_existing.append(old_clip)

        total_clips = len(clip_specs)
        for idx, spec in enumerate(clip_specs, start=1):
            if _is_cancelled():
                return "cancelled"
            clip_id = uuid.uuid4().hex[:10]
            suffix = _sanitize_filename_part(spec["suffix"])
            out_name = f"{stem} ({suffix}).mkv"
            out_path = os.path.join(output_dir, out_name)
            if os.path.abspath(out_path) == os.path.abspath(file_path):
                raise RuntimeError("Output clip path collides with original recording")
            clip_dur = sum(e - s for s, e in spec["intervals"])

            def _on_clip_frac(frac: float, base=done_out_dur, dur=clip_dur, label=spec["label"], i=idx):
                overall_frac = (base + frac * dur) / total_out_dur
                pct = cut_start_pct + overall_frac * (99.0 - cut_start_pct)
                _emit_progress(
                    pct,
                    "cutting",
                    f"Creating {label} ({i}/{total_clips})...",
                )

            _emit_progress(
                cut_start_pct + (done_out_dur / total_out_dur) * (99.0 - cut_start_pct),
                "cutting",
                f"Creating {spec['label']} ({idx}/{total_clips})...",
            )

            ok = _render_clip_from_intervals(
                source_path=file_path,
                intervals=spec["intervals"],
                output_path=out_path,
                workdir=clips_dir,
                on_fraction=_on_clip_frac,
                cancel_check=_is_cancelled,
            )
            if not ok:
                raise RuntimeError(f"Failed to produce output file for {spec['label']}")

            probed_clip = probe_media_info(out_path)
            actual_dur = (
                probed_clip["duration"] if probed_clip else clip_dur
            )
            clip_entry = {
                "id": clip_id,
                "label": spec["label"],
                "kind": spec["kind"],
                "file_path": out_path,
                "file_name": out_name,
                "file_url": f"/api/channels/recordings/{recording_id}/clips/{clip_id}/file/",
                "duration_sec": round(actual_dur, 2),
                "size_bytes": os.path.getsize(out_path),
                "ads_removed": bool(spec.get("ads_removed")),
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
            if spec.get("boundary_source"):
                clip_entry["boundary_source"] = spec["boundary_source"]
            new_clips.append(clip_entry)
            done_out_dur += clip_dur

        if _is_cancelled():
            return "cancelled"

        cp["derived_clips"] = kept_existing + new_clips
        if detected_breaks:
            cp["detected_breaks"] = detected_breaks

        if need_comskip and has_commercials:
            cp["comskip"] = {
                "status": "completed",
                "mode": "non_destructive",
                "progress": 100,
                "edl": os.path.basename(edl_path) if edl_path else None,
                "segments_kept": len(keep_intervals),
                "commercials": len(commercials),
                **({"ini_path": selected_ini} if selected_ini else {}),
            }

        original_deleted = False
        if delete_original and new_clips:
            all_verified = all(
                os.path.isfile(c["file_path"])
                and os.path.getsize(c["file_path"]) > 0
                and os.path.abspath(c["file_path"]) != os.path.abspath(file_path)
                for c in new_clips
            )
            if all_verified:
                try:
                    os.remove(file_path)
                    original_deleted = True
                    cp["original_deleted"] = True
                    cp["original_deleted_at"] = datetime.now(timezone.utc).isoformat()
                    cp.pop("file_path", None)
                    cp.pop("file_name", None)
                    cp.pop("file_url", None)
                    cp.pop("output_file_url", None)
                    shutil.rmtree(clips_dir, ignore_errors=True)
                except OSError as del_err:
                    logger.warning(
                        "Clips created for recording %s, but failed to delete original %s: %s",
                        recording_id,
                        file_path,
                        del_err,
                    )

        cp["processing_job"] = {
            "status": "completed",
            "task": "comskip" if ws_event_type == "comskip_status" else "split",
            "stage": "completed",
            "percent": 100,
            "split_mode": split_mode,
            "clips_created": len(new_clips),
            "original_deleted": original_deleted,
            "completed_at": datetime.now(timezone.utc).isoformat(),
        }
        _persist_cp()
        _ws(
            "completed",
            {
                "percent": 100,
                "clips_created": len(new_clips),
                "segments_kept": len(keep_intervals),
                "commercials": len(commercials),
                "split_mode": split_mode,
                "original_deleted": original_deleted,
            },
        )
        return "ok"
    except Exception as exc:
        logger.exception("Processing failed for recording %s: %s", recording_id, exc)
        cp["processing_job"] = {
            "status": "error",
            "task": "comskip" if ws_event_type == "comskip_status" else "split",
            "stage": "error",
            "percent": 0,
            "reason": str(exc),
        }
        if ws_event_type == "comskip_status":
            cp["comskip"] = {"status": "error", "reason": str(exc)}
        _persist_cp()
        _ws("error", {"reason": str(exc)})
        return f"error:{exc}"
    finally:
        _release_recording_process_lock(redis_client, lock_info)


_CLIP_SUFFIX_RE = re.compile(
    r"^(?P<stem>.+?)\s*\((?P<suffix>Q\d+|1st Half|2nd Half|Part\s*\d+|No Ads)\)$",
    re.IGNORECASE,
)
_FILENAME_TS_RE = re.compile(
    r"(?P<y>\d{4})(?P<m>\d{2})(?P<d>\d{2})_(?P<H>\d{2})(?P<M>\d{2})(?P<S>\d{2})"
)
_VIDEO_EXTS = frozenset({".mkv", ".mp4", ".ts"})


def _classify_clip_suffix(suffix: str) -> tuple[str, str]:
    s = suffix.strip()
    low = s.lower()
    if low.startswith("q"):
        return "quarter", s.upper()
    if "half" in low:
        return "half", "1st Half" if low.startswith("1") else "2nd Half"
    if low.startswith("part"):
        num = re.sub(r"[^0-9]", "", s)
        return "part", f"Part {num}" if num else s
    return "no_ads", "No Ads"


def _infer_recording_title(file_path: str, base_stem: str) -> str:
    """Derive a human-readable show/event title from a recording's folder layout."""
    parent_dir = os.path.dirname(os.path.abspath(file_path))
    folder_name = os.path.basename(parent_dir)
    grandparent_name = os.path.basename(os.path.dirname(parent_dir))

    # Season subfolder (e.g. TV_Shows/Show Name/Season 01/S01E02.mkv)
    if re.match(r"^(season|saison)\s*\d+$", folder_name, re.IGNORECASE) and grandparent_name:
        candidate = grandparent_name
    elif folder_name and folder_name.lower() not in {"recordings", "tv_shows", "movies", "tv", "koofr"}:
        candidate = folder_name
    else:
        candidate = _FILENAME_TS_RE.sub("", base_stem).strip(" _-") or base_stem

    # Normalize multiple spaces left by _safe_name while keeping readable separators
    return re.sub(r"\s{2,}", " — ", candidate).strip()


def _parse_start_time_from_stem(base_stem: str, fallback_mtime: float) -> datetime:
    m = _FILENAME_TS_RE.search(base_stem)
    if m:
        try:
            return datetime(
                int(m.group("y")),
                int(m.group("m")),
                int(m.group("d")),
                int(m.group("H")),
                int(m.group("M")),
                int(m.group("S")),
                tzinfo=timezone.utc,
            )
        except ValueError:
            pass
    return datetime.fromtimestamp(fallback_mtime, tz=timezone.utc)


def _clip_sort_key(clip: dict):
    label = (clip.get("label") or "").lower()
    if label == "no ads":
        return (0, 0, label)
    m_q = re.match(r"q(\d+)", label)
    if m_q:
        return (1, int(m_q.group(1)), label)
    if label.startswith("1st"):
        return (2, 1, label)
    if label.startswith("2nd"):
        return (2, 2, label)
    m_p = re.match(r"part\s*(\d+)", label)
    if m_p:
        return (3, int(m_p.group(1)), label)
    return (4, 0, label)


def run_dvr_doctor(
    *,
    dry_run: bool = False,
    cleanup_missing_db: bool = False,
    scan_roots: list[str] | None = None,
) -> dict:
    """Scan DVR storage roots to restore lost recordings, repair clips/paths/jobs, and optionally clean broken rows."""
    from datetime import timedelta
    from django.utils import timezone as dj_tz
    from apps.channels.models import Channel, Recording
    from apps.epg.models import ProgramData
    from core.models import CoreSettings

    roots_candidates = []
    if scan_roots:
        roots_candidates.extend(scan_roots)
    else:
        try:
            roots_candidates.append(CoreSettings.get_dvr_library_root())
        except Exception:
            pass
        roots_candidates.extend(["/data/recordings", "/data/recordings/koofr"])

    existing_recs = list(Recording.objects.select_related("channel").order_by("id"))
    for rec in existing_recs:
        fp = (rec.custom_properties or {}).get("file_path")
        if isinstance(fp, str) and fp:
            parent = os.path.dirname(fp)
            if os.path.isdir(parent):
                # Add root up to /data/recordings* if present, else parent
                roots_candidates.append(parent)

    roots: list[str] = []
    seen_roots: set[str] = set()
    for root in roots_candidates:
        if not root or not os.path.isdir(root):
            continue
        real = os.path.realpath(root)
        # Skip if already inside a previously added root
        if any(real == sr or real.startswith(sr + os.sep) for sr in seen_roots):
            continue
        seen_roots.add(real)
        roots.append(os.path.abspath(root))

    # Walk video files across all scan roots, grouping primary + derived clips
    disk_groups: dict[tuple[str, str], dict] = {}
    seen_real_files: set[str] = set()

    for root in roots:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                stem, ext = os.path.splitext(fname)
                if ext.lower() not in _VIDEO_EXTS:
                    continue
                fpath = os.path.join(dirpath, fname)
                try:
                    real_fp = os.path.realpath(fpath)
                    if real_fp in seen_real_files:
                        continue
                    size_bytes = os.path.getsize(fpath)
                    if size_bytes <= 0:
                        continue
                    mtime = os.path.getmtime(fpath)
                except OSError:
                    continue
                seen_real_files.add(real_fp)

                m_clip = _CLIP_SUFFIX_RE.match(stem)
                if m_clip:
                    base_stem = m_clip.group("stem").strip()
                    suffix = m_clip.group("suffix").strip()
                    kind, label = _classify_clip_suffix(suffix)
                    key = (os.path.abspath(dirpath), base_stem)
                    grp = disk_groups.setdefault(
                        key,
                        {
                            "dir": os.path.abspath(dirpath),
                            "base_stem": base_stem,
                            "primary": None,
                            "clips": [],
                        },
                    )
                    grp["clips"].append(
                        {
                            "file_path": os.path.abspath(fpath),
                            "file_name": fname,
                            "size_bytes": size_bytes,
                            "mtime": mtime,
                            "kind": kind,
                            "label": label,
                        }
                    )
                else:
                    key = (os.path.abspath(dirpath), stem)
                    grp = disk_groups.setdefault(
                        key,
                        {
                            "dir": os.path.abspath(dirpath),
                            "base_stem": stem,
                            "primary": None,
                            "clips": [],
                        },
                    )
                    # Prefer the largest file if somehow two extensions share stem
                    if grp["primary"] is None or size_bytes > grp["primary"]["size_bytes"]:
                        grp["primary"] = {
                            "file_path": os.path.abspath(fpath),
                            "file_name": fname,
                            "size_bytes": size_bytes,
                            "mtime": mtime,
                        }

    # Index existing DB recordings by known file paths & basenames
    db_by_path: dict[str, Recording] = {}
    db_by_clip_path: dict[str, Recording] = {}
    for rec in existing_recs:
        cp = rec.custom_properties or {}
        fp = cp.get("file_path")
        if isinstance(fp, str) and fp:
            db_by_path[os.path.abspath(fp)] = rec
            try:
                db_by_path[os.path.realpath(fp)] = rec
            except OSError:
                pass
        for c in cp.get("derived_clips") or []:
            if isinstance(c, dict) and isinstance(c.get("file_path"), str) and c.get("file_path"):
                db_by_clip_path[os.path.abspath(c["file_path"])] = rec
                try:
                    db_by_clip_path[os.path.realpath(c["file_path"])] = rec
                except OSError:
                    pass

    # Index disk groups by primary basename + parent folder for moved-file relinking
    groups_by_filename: dict[str, list[dict]] = {}
    for grp in disk_groups.values():
        if grp["primary"]:
            groups_by_filename.setdefault(grp["primary"]["file_name"], []).append(grp)

    matched_group_keys: set[tuple[str, str]] = set()
    now_dt = dj_tz.now()

    repaired_items = []
    broken_items = []
    stale_jobs_cleared = 0
    clips_relinked_count = 0
    removed_broken_count = 0

    for rec in existing_recs:
        cp = dict(rec.custom_properties or {}) if isinstance(rec.custom_properties, dict) else {}
        fp = cp.get("file_path")
        fp_abs = os.path.abspath(fp) if isinstance(fp, str) and fp else None
        status = cp.get("status", "")
        rec_changed = False
        repair_reasons = []

        # 1) Clear stale "running" processing jobs whose Redis lock is gone
        if (cp.get("processing_job") or {}).get("status") == "running" and not is_recording_processing_active(rec.id, cp):
            stale_jobs_cleared += 1
            repair_reasons.append("stale_job_cleared")
            if not dry_run:
                cp["processing_job"] = {
                    **cp["processing_job"],
                    "status": "error",
                    "stage": "error",
                    "reason": "stale_job_recovered",
                }
                rec_changed = True

        # 2) Match this recording to a disk group (direct path, clip path, or moved file)
        matched_grp = None
        for key, grp in disk_groups.items():
            if grp["primary"] and fp_abs and (
                grp["primary"]["file_path"] == fp_abs
                or os.path.realpath(grp["primary"]["file_path"]) == os.path.realpath(fp_abs)
            ):
                matched_grp = grp
                matched_group_keys.add(key)
                break
            if any(
                c["file_path"] in db_by_clip_path and db_by_clip_path[c["file_path"]].id == rec.id
                for c in grp["clips"]
            ):
                matched_grp = grp
                matched_group_keys.add(key)
                break

        # Moved file relink (e.g. /data/recordings/... -> /data/recordings/koofr/...)
        if matched_grp is None and fp_abs and not os.path.exists(fp_abs):
            fname = os.path.basename(fp_abs)
            candidates = groups_by_filename.get(fname, [])
            if len(candidates) == 1:
                matched_grp = candidates[0]
                matched_group_keys.add((matched_grp["dir"], matched_grp["base_stem"]))
                repair_reasons.append("file_relinked")
                if not dry_run:
                    cp["file_path"] = matched_grp["primary"]["file_path"]
                    cp["file_name"] = matched_grp["primary"]["file_name"]
                    cp["file_url"] = f"/api/channels/recordings/{rec.id}/file/"
                    cp["output_file_url"] = cp["file_url"]
                    rec_changed = True

        # 3) Re-link any unrecorded derived clips on disk beside this recording
        if matched_grp and matched_grp["clips"]:
            existing_clips = [c for c in (cp.get("derived_clips") or []) if isinstance(c, dict)]
            existing_clip_paths = {
                os.path.abspath(c["file_path"])
                for c in existing_clips
                if isinstance(c.get("file_path"), str) and c.get("file_path")
            }
            missing_clips = [
                c for c in matched_grp["clips"] if c["file_path"] not in existing_clip_paths
            ]
            if missing_clips:
                clips_relinked_count += len(missing_clips)
                repair_reasons.append(f"relinked_{len(missing_clips)}_clips")
                if not dry_run:
                    for mc in sorted(missing_clips, key=_clip_sort_key):
                        clip_id = uuid.uuid4().hex[:10]
                        probed = probe_media_info(mc["file_path"])
                        dur = probed["duration"] if probed else 0.0
                        existing_clips.append(
                            {
                                "id": clip_id,
                                "label": mc["label"],
                                "kind": mc["kind"],
                                "file_path": mc["file_path"],
                                "file_name": mc["file_name"],
                                "file_url": f"/api/channels/recordings/{rec.id}/clips/{clip_id}/file/",
                                "duration_sec": round(dur, 2),
                                "size_bytes": mc["size_bytes"],
                                "ads_removed": False,
                                "created_at": datetime.now(timezone.utc).isoformat(),
                            }
                        )
                    existing_clips.sort(key=_clip_sort_key)
                    cp["derived_clips"] = existing_clips
                    rec_changed = True

        # 4) Detect broken finished DB recordings whose files are missing everywhere
        has_any_clip_on_disk = any(
            isinstance(c, dict) and isinstance(c.get("file_path"), str) and os.path.exists(c["file_path"])
            for c in (cp.get("derived_clips") or [])
        )
        primary_exists = bool(
            (matched_grp and matched_grp["primary"] and os.path.exists(matched_grp["primary"]["file_path"]))
            or (fp_abs and os.path.exists(fp_abs))
        )
        is_finished = status in ("completed", "stopped", "interrupted") or rec.end_time < now_dt
        if is_finished and not primary_exists and not has_any_clip_on_disk:
            title = (cp.get("program") or {}).get("title") or (rec.channel.name if rec.channel else f"Recording #{rec.id}")
            broken_items.append({"id": rec.id, "title": title, "file_path": fp})
            if not dry_run and cleanup_missing_db:
                rec.delete()
                removed_broken_count += 1
                continue

        if repair_reasons:
            title = (cp.get("program") or {}).get("title") or (rec.channel.name if rec.channel else f"Recording #{rec.id}")
            repaired_items.append({"id": rec.id, "title": title, "repairs": repair_reasons})
            if rec_changed and not dry_run:
                Recording.objects.filter(pk=rec.id).update(custom_properties=cp)

    # 5) Restore orphaned recordings found on disk that are not in the DB
    restored_items = []
    for key, grp in sorted(disk_groups.items(), key=lambda item: (item[0][0].lower(), item[0][1].lower())):
        if key in matched_group_keys:
            continue
        primary = grp["primary"]
        anchor = primary or (grp["clips"][0] if grp["clips"] else None)
        if not anchor:
            continue

        title = _infer_recording_title(anchor["file_path"], grp["base_stem"])
        start_dt = _parse_start_time_from_stem(grp["base_stem"], anchor["mtime"])
        total_size = (primary["size_bytes"] if primary else 0) + sum(
            c["size_bytes"] for c in grp["clips"]
        )

        if dry_run:
            restored_items.append(
                {
                    "title": title,
                    "file_name": anchor["file_name"],
                    "start_time": start_dt.isoformat(),
                    "clips_count": len(grp["clips"]),
                    "size_bytes": total_size,
                    "original_missing": primary is None,
                }
            )
            continue

        # Probe actual duration when restoring
        duration_sec = 0.0
        if primary:
            probed = probe_media_info(primary["file_path"])
            if probed:
                duration_sec = probed["duration"]
        elif grp["clips"]:
            for c in grp["clips"]:
                probed = probe_media_info(c["file_path"])
                if probed:
                    duration_sec += probed["duration"]
        if duration_sec <= 0:
            fallback_dur = (anchor["mtime"] - start_dt.timestamp())
            duration_sec = max(60.0, fallback_dur) if fallback_dur > 0 else 3600.0
        end_dt = start_dt + timedelta(seconds=duration_sec)

        # Best-effort match to an existing Channel via EPG program history
        matched_channel = None
        poster_logo_id = None
        prog_desc = ""
        try:
            prog = (
                ProgramData.objects.filter(
                    title__iexact=title,
                    start_time__gte=start_dt - timedelta(minutes=30),
                    start_time__lte=start_dt + timedelta(minutes=30),
                )
                .select_related("epg")
                .first()
            )
            if prog:
                prog_desc = prog.description or ""
                if prog.epg_id:
                    matched_channel = Channel.objects.filter(epg_data_id=prog.epg_id).first()
                    if matched_channel:
                        poster_logo_id = matched_channel.logo_id
        except Exception:
            pass

        rec_cp = {
            "status": "completed",
            "program": {
                "title": title,
                "description": prog_desc,
            },
            "recovered_by_doctor": True,
            "recovered_at": datetime.now(timezone.utc).isoformat(),
        }
        if poster_logo_id:
            rec_cp["poster_logo_id"] = poster_logo_id
        if matched_channel:
            rec_cp["channel_name"] = matched_channel.name
            rec_cp["channel_number"] = matched_channel.channel_number

        rec = Recording.objects.create(
            channel=matched_channel,
            start_time=start_dt,
            end_time=end_dt,
            custom_properties=rec_cp,
        )

        if primary:
            rec_cp["file_path"] = primary["file_path"]
            rec_cp["file_name"] = primary["file_name"]
            rec_cp["file_url"] = f"/api/channels/recordings/{rec.id}/file/"
            rec_cp["output_file_url"] = rec_cp["file_url"]
        else:
            rec_cp["original_deleted"] = True

        # Attach derived clips
        if grp["clips"]:
            derived = []
            for mc in sorted(grp["clips"], key=_clip_sort_key):
                clip_id = uuid.uuid4().hex[:10]
                probed_c = probe_media_info(mc["file_path"])
                c_dur = probed_c["duration"] if probed_c else 0.0
                derived.append(
                    {
                        "id": clip_id,
                        "label": mc["label"],
                        "kind": mc["kind"],
                        "file_path": mc["file_path"],
                        "file_name": mc["file_name"],
                        "file_url": f"/api/channels/recordings/{rec.id}/clips/{clip_id}/file/",
                        "duration_sec": round(c_dur, 2),
                        "size_bytes": mc["size_bytes"],
                        "ads_removed": False,
                        "created_at": datetime.now(timezone.utc).isoformat(),
                    }
                )
            rec_cp["derived_clips"] = derived

        # Attach existing EDL if present beside the recording
        if primary:
            stem_dir = os.path.dirname(primary["file_path"])
            for entry in os.listdir(stem_dir):
                if entry.startswith(".dvr_") and entry.endswith("_clips"):
                    cand_edl = os.path.join(stem_dir, entry, f"{grp['base_stem']}.edl")
                    if os.path.isfile(cand_edl):
                        rec_cp["comskip"] = {
                            "status": "completed",
                            "mode": "non_destructive",
                            "progress": 100,
                            "edl": f"{grp['base_stem']}.edl",
                        }
                        break

        Recording.objects.filter(pk=rec.id).update(custom_properties=rec_cp)
        restored_items.append(
            {
                "id": rec.id,
                "title": title,
                "file_name": anchor["file_name"],
                "start_time": start_dt.isoformat(),
                "clips_count": len(grp["clips"]),
                "size_bytes": total_size,
                "original_missing": primary is None,
            }
        )

    if not dry_run and (restored_items or repaired_items or removed_broken_count):
        try:
            from core.utils import send_websocket_update

            send_websocket_update(
                "updates",
                "update",
                {
                    "success": True,
                    "type": "recordings_refreshed",
                    "restored": len(restored_items),
                    "repaired": len(repaired_items),
                },
            )
        except Exception:
            pass

    return {
        "restored_count": len(restored_items),
        "repaired_count": len(repaired_items),
        "clips_relinked_count": clips_relinked_count,
        "stale_jobs_cleared": stale_jobs_cleared,
        "broken_db_count": len(broken_items),
        "removed_broken_count": removed_broken_count,
        "restored_items": restored_items,
        "repaired_items": repaired_items,
        "broken_items": broken_items,
    }
