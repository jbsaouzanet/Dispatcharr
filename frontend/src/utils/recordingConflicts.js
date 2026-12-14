const TERMINAL_STATUSES = new Set([
  'completed',
  'stopped',
  'interrupted',
  'failed',
]);

/**
 * Parse a playback target for conflict checks.
 * Returns null for local DVR recording playback or unrecognized URLs without identifiers.
 */
export function parsePlaybackTarget(url, type = 'live', metadata = null) {
  if (typeof url === 'string' && url.includes('/api/channels/recordings/')) {
    return null;
  }

  if (type === 'vod') {
    const vodMatch =
      typeof url === 'string'
        ? url.match(/\/proxy\/vod\/(movie|episode|series)\/([^/?#]+)/i)
        : null;
    const rawType = vodMatch?.[1]?.toLowerCase() || metadata?.content_type;
    const contentType =
      rawType === 'movie'
        ? 'movie'
        : rawType === 'episode' || rawType === 'series'
          ? 'episode'
          : metadata?.season_number != null || metadata?.episode_number != null
            ? 'episode'
            : 'movie';
    const contentUuid = vodMatch?.[2] || metadata?.uuid || metadata?.content_uuid;
    if (!contentUuid) return null;
    return {
      content_type: contentType,
      content_uuid: String(contentUuid),
    };
  }

  const liveMatch =
    typeof url === 'string'
      ? url.match(/\/proxy\/ts\/stream\/([^/?#]+)/i)
      : null;
  const channelUuid = liveMatch?.[1] || metadata?.channelUuid || metadata?.uuid;
  const channelId = metadata?.channelId ?? metadata?.channel_id ?? null;
  if (!channelUuid && channelId == null) {
    return null;
  }
  return {
    content_type: 'live',
    ...(channelId != null ? { channel_id: channelId } : {}),
    ...(channelUuid ? { channel_uuid: String(channelUuid) } : {}),
  };
}

/**
 * Extract non-terminal recording windows for TV Guide conflict hints.
 */
export function getActiveRecordingWindows(recordings = []) {
  if (!Array.isArray(recordings)) return [];
  return recordings
    .filter((rec) => {
      const status = rec?.custom_properties?.status;
      return (
        rec &&
        rec.start_time &&
        rec.end_time &&
        !TERMINAL_STATUSES.has(status)
      );
    })
    .map((rec) => ({
      id: rec.id,
      channelId: rec.channel,
      title: rec?.custom_properties?.program?.title || rec.channel_name || `Recording #${rec.id}`,
      startMs: Date.parse(rec.start_time),
      endMs: Date.parse(rec.end_time),
      status: rec?.custom_properties?.status || 'scheduled',
    }))
    .filter((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs));
}

/**
 * Return existing non-terminal recordings that overlap a program window on other channels.
 */
export function findOverlappingRecordingsForProgram(
  program,
  recordingWindows = [],
  channelId = null,
  turnaroundMs = 10000
) {
  if (!program || !Array.isArray(recordingWindows) || recordingWindows.length === 0) {
    return [];
  }
  const startMs =
    typeof program.startMs === 'number'
      ? program.startMs
      : Date.parse(program.start_time);
  const endMs =
    typeof program.endMs === 'number'
      ? program.endMs
      : Date.parse(program.end_time);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return [];
  }

  return recordingWindows.filter((win) => {
    // Same program already scheduled on this channel is not a cross-channel conflict.
    if (
      channelId != null &&
      String(win.channelId) === String(channelId) &&
      Math.abs(win.startMs - startMs) < 60000 &&
      Math.abs(win.endMs - endMs) < 60000
    ) {
      return false;
    }
    return win.startMs - turnaroundMs < endMs && win.endMs + turnaroundMs > startMs;
  });
}

/**
 * Check DVR conflicts before creating a recording; invokes onConflict when user choice is needed.
 */
export async function scheduleRecordingWithConflictCheck({
  payload,
  checkConflicts = null,
  createRecordingFn,
  onConflict,
}) {
  if (typeof checkConflicts === 'function') {
    const conflictData = await checkConflicts(payload);
    if (conflictData?.has_conflict && typeof onConflict === 'function') {
      onConflict(conflictData, payload);
      return { conflict: true, data: conflictData };
    }
  }
  const created = await createRecordingFn(payload);
  return { conflict: false, data: created };
}

/**
 * Compute normalized [leftPct, widthPct] percentages for the conflict mini-timeline.
 */
export function computeConflictTimeline(conflictData, selectedResolution = null) {
  if (!conflictData) {
    return { items: [], preview: null, minMs: 0, maxMs: 0 };
  }
  const allConflicts = [
    ...(conflictData.before_conflicts || []),
    ...(conflictData.covering_conflicts || []),
    ...(conflictData.after_conflicts || []),
  ];
  const proposedStartMs = Date.parse(conflictData.proposed_start_time);
  const proposedEndMs = Date.parse(conflictData.proposed_end_time);

  const times = [proposedStartMs, proposedEndMs];
  allConflicts.forEach((c) => {
    times.push(Date.parse(c.start_time), Date.parse(c.end_time));
  });
  const validTimes = times.filter(Number.isFinite);
  const minMs = Math.min(...validTimes);
  const maxMs = Math.max(...validTimes);
  const span = Math.max(1, maxMs - minMs);

  const toPct = (startMs, endMs) => ({
    leftPct: Math.max(0, Math.min(100, ((startMs - minMs) / span) * 100)),
    widthPct: Math.max(
      2,
      Math.min(100, ((Math.max(startMs, endMs) - startMs) / span) * 100)
    ),
  });

  const adjustmentsById = new Map();
  (selectedResolution?.adjustments || []).forEach((adj) => {
    adjustmentsById.set(adj.id, adj);
  });

  const items = allConflicts.map((c) => {
    const origStart = Date.parse(c.start_time);
    const origEnd = Date.parse(c.end_time);
    const adj = adjustmentsById.get(c.id);
    const effStart =
      adj?.operation === 'delete'
        ? origStart
        : adj?.new_start_time
          ? Date.parse(adj.new_start_time)
          : origStart;
    const effEnd =
      adj?.operation === 'delete'
        ? origStart
        : adj?.new_end_time
          ? Date.parse(adj.new_end_time)
          : origEnd;
    return {
      ...c,
      deleted: adj?.operation === 'delete',
      originalBar: toPct(origStart, origEnd),
      effectiveBar: adj?.operation === 'delete' ? null : toPct(effStart, effEnd),
    };
  });

  const targetStart = selectedResolution?.proposed_start_time
    ? Date.parse(selectedResolution.proposed_start_time)
    : proposedStartMs;
  const targetEnd = selectedResolution?.proposed_end_time
    ? Date.parse(selectedResolution.proposed_end_time)
    : proposedEndMs;

  return {
    minMs,
    maxMs,
    items,
    originalProposedBar: toPct(proposedStartMs, proposedEndMs),
    effectiveProposedBar: toPct(targetStart, targetEnd),
    keptMinutes: Math.max(0, Math.round((targetEnd - targetStart) / 60000)),
    totalMinutes: Math.max(1, Math.round((proposedEndMs - proposedStartMs) / 60000)),
  };
}
