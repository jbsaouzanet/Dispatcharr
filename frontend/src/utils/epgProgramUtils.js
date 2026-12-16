import { convertToMs, format } from './dateTimeUtils.js';
import {
  formatSeasonEpisode,
  matchChannelByTvgId,
} from './guideUtils.js';
import {
  MS_PER_HOUR,
  getLocalDayStartMs,
  getLocalDayTimeMs,
} from './guideWindow.js';

const MS_PER_DAY = 24 * MS_PER_HOUR;

/**
 * Normalize a program returned by `/api/epg/programs/search/` or `/api/epg/grid/`
 * so modals, detail views, and recording helpers read consistent fields.
 */
export function normalizeEpgProgram(item) {
  if (!item) return null;
  const cp = item.custom_properties || {};
  const startMs = item.startMs ?? convertToMs(item.start_time);
  const endMs = item.endMs ?? convertToMs(item.end_time);

  return {
    ...item,
    startMs,
    endMs,
    season: item.season ?? cp.season ?? null,
    episode: item.episode ?? cp.episode ?? null,
    categories: item.categories ?? cp.categories ?? [],
    seasonEpisodeLabel: formatSeasonEpisode(
      item.season ?? cp.season,
      item.episode ?? cp.episode
    ),
  };
}

/**
 * Resolve the best matching Channel object for a program search/grid item.
 */
export function resolveProgramChannel(item, channelById, channelIdByTvgId) {
  if (!item) return null;
  const firstChannelId = item.channels?.[0]?.id;
  if (firstChannelId != null && channelById?.has(firstChannelId)) {
    return channelById.get(firstChannelId);
  }
  if (item.tvg_id && channelIdByTvgId && channelById) {
    const matched = matchChannelByTvgId(
      channelIdByTvgId,
      channelById,
      item.tvg_id
    );
    if (matched) return matched;
  }
  return item.channels?.[0] || null;
}

/**
 * Compute ISO `start_after` / `start_before` bounds for search scope presets.
 */
export function getSearchScopeBounds(scope, nowMs = Date.now()) {
  const todayStartMs = getLocalDayStartMs(nowMs);
  const tomorrowStartMs = getLocalDayTimeMs(todayStartMs + MS_PER_DAY + 2 * MS_PER_HOUR, 0, 0);

  switch (scope) {
    case 'today':
      return {
        startAfter: new Date(todayStartMs).toISOString(),
        startBefore: new Date(tomorrowStartMs - 1).toISOString(),
      };
    case 'tomorrow': {
      const dayAfterMs = getLocalDayTimeMs(
        tomorrowStartMs + MS_PER_DAY + 2 * MS_PER_HOUR,
        0,
        0
      );
      return {
        startAfter: new Date(tomorrowStartMs).toISOString(),
        startBefore: new Date(dayAfterMs - 1).toISOString(),
      };
    }
    case 'week':
      return {
        startAfter: new Date(nowMs - 1 * MS_PER_HOUR).toISOString(),
        startBefore: new Date(nowMs + 7 * MS_PER_DAY).toISOString(),
      };
    case 'two_weeks':
      return {
        startAfter: new Date(nowMs - 1 * MS_PER_HOUR).toISOString(),
        startBefore: new Date(nowMs + 14 * MS_PER_DAY).toISOString(),
      };
    case 'all':
    default:
      return { startAfter: null, startBefore: null };
  }
}

/**
 * Format a relative day label (`Today`, `Tomorrow`, or weekday + date).
 */
export function formatRelativeDayHeader(dayStartMs, nowMs = Date.now(), dateFormat = 'MMM D') {
  const todayStartMs = getLocalDayStartMs(nowMs);
  const tomorrowStartMs = getLocalDayStartMs(todayStartMs + 36 * MS_PER_HOUR);
  const targetStartMs = getLocalDayStartMs(dayStartMs);

  if (targetStartMs === todayStartMs) {
    return `Today • ${format(targetStartMs, dateFormat)}`;
  }
  if (targetStartMs === tomorrowStartMs) {
    return `Tomorrow • ${format(targetStartMs, dateFormat)}`;
  }
  return `${format(targetStartMs, 'dddd')} • ${format(targetStartMs, dateFormat)}`;
}

/**
 * Group chronological programs by local calendar day.
 */
export function groupProgramsByLocalDay(programs, nowMs = Date.now(), dateFormat = 'MMM D') {
  const groups = [];
  const byKey = new Map();

  for (const raw of programs || []) {
    const program = normalizeEpgProgram(raw);
    if (!program || Number.isNaN(program.startMs)) continue;

    const dayStartMs = getLocalDayStartMs(program.startMs);
    const key = String(dayStartMs);

    if (!byKey.has(key)) {
      const group = {
        dayKey: key,
        dayStartMs,
        dayLabel: formatRelativeDayHeader(dayStartMs, nowMs, dateFormat),
        programs: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).programs.push(program);
  }

  for (const group of groups) {
    group.programs.sort((a, b) => a.startMs - b.startMs);
  }
  groups.sort((a, b) => a.dayStartMs - b.dayStartMs);

  return groups;
}

/**
 * Format program duration concisely (e.g. `1h 30m` or `45m`).
 */
export function formatDurationCompact(startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null;
  }
  const totalMinutes = Math.round((endMs - startMs) / 60000);
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}
