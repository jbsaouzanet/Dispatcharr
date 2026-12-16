import {
  convertToMs,
  initializeTime,
  startOfDay,
  isBefore,
  isAfter,
  isSame,
  add,
  diff,
  format,
  getNow,
  getNowMs,
  roundToNearest,
} from './dateTimeUtils.js';
import API from '../api.js';

const UNICODE_SUPERSCRIPT_AND_SMALLCAPS_MAP = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  'ᵃ': 'a', 'ᵇ': 'b', 'ᶜ': 'c', 'ᵈ': 'd', 'ᵉ': 'e',
  'ᶠ': 'f', 'ᵍ': 'g', 'ʰ': 'h', 'ⁱ': 'i', 'ʲ': 'j',
  'ᵏ': 'k', 'ˡ': 'l', 'ᵐ': 'm', 'ⁿ': 'n', 'ᵒ': 'o',
  'ᵖ': 'p', 'ʳ': 'r', 'ˢ': 's', 'ᵗ': 't', 'ᵘ': 'u',
  'ᵛ': 'v', 'ʷ': 'w', 'ˣ': 'x', 'ʸ': 'y', 'ᶻ': 'z',
  'ᴬ': 'A', 'ᴮ': 'B', 'ᴰ': 'D', 'ᴱ': 'E', 'ᴳ': 'G',
  'ᴴ': 'H', 'ᴵ': 'I', 'ᴶ': 'J', 'ᴷ': 'K', 'ᴸ': 'L',
  'ᴹ': 'M', 'ᴺ': 'N', 'ᴼ': 'O', 'ᴾ': 'P', 'ᴿ': 'R',
  'ᵀ': 'T', 'ᵁ': 'U', 'ⱽ': 'V', 'ᵂ': 'W',
  'ᴀ': 'A', 'ʙ': 'B', 'ᴄ': 'C', 'ᴅ': 'D', 'ᴇ': 'E',
  'ꜰ': 'F', 'ɢ': 'G', 'ʜ': 'H', 'ɪ': 'I', 'ᴊ': 'J',
  'ᴋ': 'K', 'ʟ': 'L', 'ᴍ': 'M', 'ɴ': 'N', 'ᴏ': 'O',
  'ᴘ': 'P', 'ʀ': 'R', 'ꜱ': 'S', 'ᴛ': 'T', 'ᴜ': 'U',
  'ᴠ': 'V', 'ᴡ': 'W', 'ʏ': 'Y', 'ᴢ': 'Z',
};

const UNICODE_TAG_CHAR_REGEX = new RegExp(
  `[${Object.keys(UNICODE_SUPERSCRIPT_AND_SMALLCAPS_MAP).join('')}]`,
  'g'
);

const QUALITY_TOKEN_ATOM =
  '(?:4K|UHD|SUPER\\s*HD|FHD|1080P|H\\.?265|H\\.?264|HEVC|AVC|HD|720P|SD|VIP|BACKUP|RAW|HDR10|HDR|50FPS|60FPS)';
const CONCAT_QUALITY_SPLIT_REGEX = new RegExp(
  `(${QUALITY_TOKEN_ATOM})(?=${QUALITY_TOKEN_ATOM})`,
  'gi'
);

function normalizeChannelNameForQuality(channelName) {
  const mapped = String(channelName || '').replace(
    UNICODE_TAG_CHAR_REGEX,
    (ch) => UNICODE_SUPERSCRIPT_AND_SMALLCAPS_MAP[ch] || ch
  );
  // Split glued quality/codec tokens (e.g. "4KUHD", "FHDH265") so \b word-boundary regexes match.
  return mapped.replace(CONCAT_QUALITY_SPLIT_REGEX, '$1 ');
}

const QUALITY_RESOLUTIONS = [
  { regex: /\b(4k|uhd)\b/i, rank: 5 },
  { regex: /\b(super\s*hd)\b/i, rank: 4.2, label: 'SUPERHD' },
  { regex: /\b(fhd|1080p)\b/i, rank: 4 },
  { regex: /\b(hd|720p)\b/i, rank: 2 },
  { regex: /\b(sd)\b/i, rank: 1 },
];
const CODEC_REGEX = /\b(h\.?265|hevc)\b/i;
const EXTRA_TAG_REGEX = /\b(vip|backup|raw|hdr10|hdr|50fps|60fps)\b/gi;
const STRIP_QUALITY_TOKENS_REGEX =
  /\b(4k|uhd|super\s*hd|fhd|1080p|h\.?265|h\.?264|hevc|avc|hd|720p|sd|vip|backup|raw|hdr10|hdr|50fps|60fps)\b/gi;

/**
 * Extract quality label, rank, optional extraTag, and normalized baseName from a channel name.
 */
export function extractChannelQuality(channelName) {
  const raw = normalizeChannelNameForQuality(channelName);

  let resMatch = null;
  let resRank = 0;
  for (const entry of QUALITY_RESOLUTIONS) {
    const match = raw.match(entry.regex);
    if (match) {
      resMatch = entry.label || match[1].toUpperCase();
      resRank = entry.rank;
      break;
    }
  }

  const codecRaw = raw.match(CODEC_REGEX)?.[1] ?? null;
  const codecLabel = codecRaw
    ? codecRaw.toUpperCase().replace(/^H\.265$/, 'H265')
    : null;

  const extraMatches = raw.match(EXTRA_TAG_REGEX) || [];
  const uniqueExtras = [...new Set(extraMatches.map((m) => m.toUpperCase()))];
  const extraTag = uniqueExtras.length > 0 ? uniqueExtras.join(' ') : null;

  let rank = 0;
  let label = extraTag || 'Std';
  if (resMatch && codecLabel) {
    rank = resRank + 0.5;
    label = `${resMatch} ${codecLabel}`;
  } else if (resMatch) {
    rank = resRank;
    label = resMatch;
  } else if (codecLabel) {
    rank = 3;
    label = codecLabel;
  }

  const baseName = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(STRIP_QUALITY_TOKENS_REGEX, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([|:-])(?:\s*[|:-])+/g, '$1')
    .replace(/^[\s|:-]+|[\s|:-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\bsport\b/g, 'sports');

  return { label, rank, baseName, extraTag };
}

function getChannelEpgInfo(channel, tvgsById, epgs) {
  const hasEpgId = channel.epg_data_id != null && channel.epg_data_id !== '';
  const tvgRecord = hasEpgId ? tvgsById?.[channel.epg_data_id] : null;
  const epgSource = tvgRecord?.epg_source
    ? epgs?.[tvgRecord.epg_source]
    : null;
  const isDummy = epgSource?.source_type === 'dummy';
  const regularTvgId =
    !isDummy &&
    tvgRecord?.tvg_id != null &&
    String(tvgRecord.tvg_id).trim() !== ''
      ? String(tvgRecord.tvg_id).trim()
      : null;

  return {
    isDummy,
    regularTvgId,
    hasTvgRecord: Boolean(tvgRecord),
    hasEpgId,
  };
}

function toSortableChannelNumber(value) {
  const num = Number(value);
  return !Number.isFinite(num) || num <= 0 ? Infinity : num;
}

function compareChannelNumbers(aChannel, bChannel) {
  const aNum = toSortableChannelNumber(aChannel.channel_number);
  const bNum = toSortableChannelNumber(bChannel.channel_number);
  if (aNum !== bNum) return aNum - bNum;
  return 0;
}

function compareCanonicalItems(a, b) {
  const aLogo = Boolean(a.channel.logo_id);
  const bLogo = Boolean(b.channel.logo_id);
  if (aLogo !== bLogo) return bLogo ? 1 : -1;
  const numDiff = compareChannelNumbers(a.channel, b.channel);
  if (numDiff !== 0) return numDiff;
  if (a.hasTvgRecord !== b.hasTvgRecord) return b.hasTvgRecord ? 1 : -1;
  if (a.hasEpgId !== b.hasEpgId) return b.hasEpgId ? 1 : -1;
  if (b.quality.rank !== a.quality.rank) return b.quality.rank - a.quality.rank;
  return a.order - b.order;
}

function getGroupMinChannelNumber(entry) {
  let minNum = Infinity;
  for (const v of entry.variants || []) {
    const n = toSortableChannelNumber(v?.channel?.channel_number);
    if (n < minNum) minNum = n;
  }
  return minNum;
}

function disambiguateVariants(sortedItems) {
  const baseCounts = new Map();
  for (const item of sortedItems) {
    baseCounts.set(
      item.quality.label,
      (baseCounts.get(item.quality.label) || 0) + 1
    );
  }

  const usedLabels = new Set();
  return sortedItems.map((item, idx) => {
    let qualityLabel = item.quality.label;
    if (
      (baseCounts.get(qualityLabel) || 0) > 1 &&
      item.quality.extraTag &&
      qualityLabel !== item.quality.extraTag
    ) {
      qualityLabel =
        qualityLabel === 'Std'
          ? item.quality.extraTag
          : `${qualityLabel} ${item.quality.extraTag}`;
    }

    if (usedLabels.has(qualityLabel)) {
      const chNum = item.channel.channel_number;
      const numSuffix =
        chNum != null && chNum !== '' ? `#${chNum}` : `#${idx + 1}`;
      let candidate = `${qualityLabel} ${numSuffix}`;
      let suffixCounter = idx + 1;
      while (usedLabels.has(candidate)) {
        candidate = `${qualityLabel} #${suffixCounter}`;
        suffixCounter += 1;
      }
      qualityLabel = candidate;
    }

    usedLabels.add(qualityLabel);
    return {
      channel: item.channel,
      qualityLabel,
      qualityRank: item.quality.rank,
    };
  });
}

function buildGroupedEntry(items, groupKey, preferredVariants) {
  const sortedItems = [...items].sort((a, b) => {
    if (b.quality.rank !== a.quality.rank) return b.quality.rank - a.quality.rank;
    if (a.hasTvgRecord !== b.hasTvgRecord) return b.hasTvgRecord ? 1 : -1;
    if (a.hasEpgId !== b.hasEpgId) return b.hasEpgId ? 1 : -1;
    const numDiff = compareChannelNumbers(a.channel, b.channel);
    if (numDiff !== 0) return numDiff;
    return a.order - b.order;
  });

  const variants = disambiguateVariants(sortedItems);
  const canonicalItem = [...sortedItems].sort(compareCanonicalItems)[0];
  const canonicalChannel = canonicalItem.channel;
  const epgItem =
    sortedItems.find((i) => i.hasTvgRecord) ||
    sortedItems.find((i) => i.hasEpgId) ||
    canonicalItem;
  const epgChannel = epgItem.channel;

  const preferredId = preferredVariants?.[groupKey];
  const preferredMatch =
    preferredId != null
      ? variants.find((v) => String(v.channel.id) === String(preferredId))
      : null;
  const preferredChannel = preferredMatch
    ? preferredMatch.channel
    : variants[0].channel;

  return {
    ...canonicalChannel,
    isGroup: variants.length > 1,
    groupKey,
    canonicalChannel,
    epgChannel,
    preferredChannel,
    variants,
    variantChannelIds: variants.map((v) => v.channel.id),
  };
}

/**
 * Group quality/codec variants of the same logical channel into unified guide entries.
 */
export function groupGuideChannels(
  channels,
  tvgsById = {},
  epgs = {},
  options = {}
) {
  if (!Array.isArray(channels) || channels.length === 0) {
    return [];
  }

  const { enabled = true, preferredVariants = {} } = options || {};

  if (!enabled) {
    return channels.map((channel, idx) => {
      const quality = extractChannelQuality(channel.name);
      const epgInfo = getChannelEpgInfo(channel, tvgsById, epgs);
      const groupKey = `ch-${channel.id ?? channel.uuid ?? idx}`;
      return buildGroupedEntry(
        [{ channel, quality, ...epgInfo, order: idx }],
        groupKey,
        preferredVariants
      );
    });
  }

  const bucketsByBaseName = new Map();
  const groupedItemsList = [];

  channels.forEach((channel, idx) => {
    const quality = extractChannelQuality(channel.name);
    const epgInfo = getChannelEpgInfo(channel, tvgsById, epgs);
    const item = { channel, quality, ...epgInfo, order: idx };

    if (epgInfo.isDummy || !quality.baseName) {
      const prefix = epgInfo.isDummy ? 'dummy' : 'ch';
      const groupKey = `${prefix}-${channel.id ?? channel.uuid ?? idx}`;
      groupedItemsList.push({
        order: idx,
        entry: buildGroupedEntry([item], groupKey, preferredVariants),
      });
      return;
    }

    if (!bucketsByBaseName.has(quality.baseName)) {
      bucketsByBaseName.set(quality.baseName, []);
    }
    bucketsByBaseName.get(quality.baseName).push(item);
  });

  for (const [baseName, items] of bucketsByBaseName.entries()) {
    const tvgBuckets = new Map();
    const noTvgItems = [];

    for (const item of items) {
      if (item.regularTvgId) {
        if (!tvgBuckets.has(item.regularTvgId)) {
          tvgBuckets.set(item.regularTvgId, []);
        }
        tvgBuckets.get(item.regularTvgId).push(item);
      } else {
        noTvgItems.push(item);
      }
    }

    if (tvgBuckets.size <= 1) {
      groupedItemsList.push({
        order: items[0].order,
        entry: buildGroupedEntry(items, baseName, preferredVariants),
      });
    } else {
      for (const [tvgId, bucketItems] of tvgBuckets.entries()) {
        groupedItemsList.push({
          order: bucketItems[0].order,
          entry: buildGroupedEntry(
            bucketItems,
            `${baseName}::${tvgId}`,
            preferredVariants
          ),
        });
      }
      if (noTvgItems.length > 0) {
        groupedItemsList.push({
          order: noTvgItems[0].order,
          entry: buildGroupedEntry(
            noTvgItems,
            `${baseName}::no-epg`,
            preferredVariants
          ),
        });
      }
    }
  }

  return groupedItemsList
    .sort((a, b) => {
      const aMin = getGroupMinChannelNumber(a.entry);
      const bMin = getGroupMinChannelNumber(b.entry);
      if (aMin !== bMin) return aMin - bMin;
      return a.order - b.order;
    })
    .map((item) => item.entry);
}

/**
 * Resolve programs for each grouped channel row from its EPG-bearing or populated variants.
 */
export function mapGroupedProgramsByChannel(
  programsByChannelId,
  groupedChannels
) {
  const result = new Map();
  if (!programsByChannelId?.size || !groupedChannels?.length) {
    return result;
  }

  for (const entry of groupedChannels) {
    const candidateIds = [];
    if (entry.epgChannel?.id != null) {
      candidateIds.push(entry.epgChannel.id);
    }
    if (Array.isArray(entry.variantChannelIds)) {
      for (const id of entry.variantChannelIds) {
        if (id != null && !candidateIds.includes(id)) {
          candidateIds.push(id);
        }
      }
    }
    if (entry.id != null && !candidateIds.includes(entry.id)) {
      candidateIds.push(entry.id);
    }

    for (const candidateId of candidateIds) {
      const programs = programsByChannelId.get(candidateId);
      if (Array.isArray(programs) && programs.length > 0) {
        result.set(entry.id, [...programs]);
        break;
      }
    }
  }

  return result;
}

export const PROGRAM_HEIGHT = 90;
/** Layout constants */
export const CHANNEL_WIDTH = 120; // Width of the channel/logo column
export const HOUR_WIDTH = 450; // Increased from 300 to 450 to make each program wider
export const MINUTE_INCREMENT = 15; // For positioning programs every 15 min
export const MINUTE_BLOCK_WIDTH = HOUR_WIDTH / (60 / MINUTE_INCREMENT);
/** Pixels per millisecond on the guide timeline. */
export const PX_PER_MS = MINUTE_BLOCK_WIDTH / (MINUTE_INCREMENT * 60000);
/** Gap in pixels between adjacent program cards. */
export const PROGRAM_GAP_PX = 2;

export function buildChannelIdMap(channels, tvgsById, epgs = {}) {
  const map = new Map();
  channels.forEach((channel) => {
    const tvgRecord = channel.epg_data_id
      ? tvgsById[channel.epg_data_id]
      : null;

    // For dummy EPG sources, ALWAYS use channel UUID to ensure unique programs per channel
    // This prevents multiple channels with the same dummy EPG from showing identical data
    let tvgId;
    if (tvgRecord?.epg_source) {
      const epgSource = epgs[tvgRecord.epg_source];
      if (epgSource?.source_type === 'dummy') {
        // Dummy EPG: use channel UUID for uniqueness
        tvgId = channel.uuid;
      } else {
        // Regular EPG: use tvg_id from EPG data, or fall back to channel UUID
        tvgId = tvgRecord.tvg_id ?? channel.uuid;
      }
    } else {
      // No EPG data: use channel UUID
      tvgId = channel.uuid;
    }

    if (tvgId) {
      const tvgKey = String(tvgId);
      if (!map.has(tvgKey)) {
        map.set(tvgKey, []);
      }
      map.get(tvgKey).push(channel.id);
    }
  });
  return map;
}

export const mapProgramsByChannel = (programs, channelIdByTvgId) => {
  if (!programs?.length || !channelIdByTvgId?.size) {
    return new Map();
  }

  const map = new Map();
  const nowMs = getNowMs();

  programs.forEach((program) => {
    const channelIds = channelIdByTvgId.get(String(program.tvg_id));
    if (!channelIds || channelIds.length === 0) {
      return;
    }

    const startMs = program.startMs ?? convertToMs(program.start_time);
    const endMs = program.endMs ?? convertToMs(program.end_time);

    const programData = {
      ...program,
      startMs,
      endMs,
      programStart: initializeTime(startMs),
      programEnd: initializeTime(endMs),
      // Precompute live/past status
      isLive: nowMs >= startMs && nowMs < endMs,
      isPast: nowMs >= endMs,
    };

    // Add this program to all channels that share the same TVG ID
    channelIds.forEach((channelId) => {
      if (!map.has(channelId)) {
        map.set(channelId, []);
      }
      map.get(channelId).push(programData);
    });
  });

  map.forEach((list) => {
    list.sort((a, b) => a.startMs - b.startMs);
  });

  return map;
};

export function computeRowHeights(
  filteredChannels,
  defaultHeight = PROGRAM_HEIGHT
) {
  if (!filteredChannels?.length) {
    return [];
  }

  return filteredChannels.map(() => defaultHeight);
}

export const fetchPrograms = async (params = new URLSearchParams()) => {
  console.log('Fetching program grid...');
  const fetched = await API.getGrid(params);
  console.log(`Received ${fetched.length} programs`);

  return fetched.map((program) => {
    return {
      ...program,
      startMs: convertToMs(program.start_time),
      endMs: convertToMs(program.end_time),
    };
  });
};

export const sortChannels = (channels) => {
  // Include ALL channels, sorted by channel number - don't filter by EPG data
  const sortedChannels = Object.values(channels).sort(
    (a, b) => (a.channel_number || Infinity) - (b.channel_number || Infinity)
  );

  console.log(`Using all ${sortedChannels.length} available channels`);
  return sortedChannels;
};

export const filterGuideChannels = (
  guideChannels,
  searchQuery,
  selectedGroupId,
  selectedProfileId,
  profiles
) => {
  return guideChannels.filter((channel) => {
    // Search filter
    if (searchQuery) {
      if (!channel.name.toLowerCase().includes(searchQuery.toLowerCase()))
        return false;
    }

    // Channel group filter
    if (selectedGroupId !== 'all') {
      if (channel.channel_group_id !== parseInt(selectedGroupId)) return false;
    }

    // Profile filter
    if (selectedProfileId !== 'all') {
      const profileChannels = profiles[selectedProfileId]?.channels || [];
      const enabledChannelIds = Array.isArray(profileChannels)
        ? profileChannels.filter((pc) => pc.enabled).map((pc) => pc.id)
        : profiles[selectedProfileId]?.channels instanceof Set
          ? Array.from(profiles[selectedProfileId].channels)
          : [];

      if (!enabledChannelIds.includes(channel.id)) return false;
    }

    return true;
  });
};

export const calculateEarliestProgramStart = (programs, defaultStart) => {
  if (!programs.length) return defaultStart;
  return programs.reduce((acc, p) => {
    const s = initializeTime(p.start_time);
    return isBefore(s, acc) ? s : acc;
  }, defaultStart);
};

export const calculateLatestProgramEnd = (programs, defaultEnd) => {
  if (!programs.length) return defaultEnd;
  return programs.reduce((acc, p) => {
    const e = initializeTime(p.end_time);
    return isAfter(e, acc) ? e : acc;
  }, defaultEnd);
};

export const calculateStart = (earliestProgramStart, defaultStart) => {
  return isBefore(earliestProgramStart, defaultStart)
    ? earliestProgramStart
    : defaultStart;
};

export const calculateEnd = (latestProgramEnd, defaultEnd) => {
  return isAfter(latestProgramEnd, defaultEnd) ? latestProgramEnd : defaultEnd;
};

export const mapChannelsById = (guideChannels) => {
  const map = new Map();
  guideChannels.forEach((channel) => {
    map.set(channel.id, channel);
  });
  return map;
};

const _terminalStatuses = new Set([
  'stopped',
  'completed',
  'interrupted',
  'failed',
]);

export const mapRecordingsByProgramId = (recordings) => {
  const map = new Map();
  (recordings || []).forEach((recording) => {
    const programId = recording?.custom_properties?.program?.id;
    const status = recording?.custom_properties?.status;
    // Only show indicator for pending/active recordings, not terminal ones
    if (programId != null && !_terminalStatuses.has(status)) {
      map.set(programId, recording);
    }
  });
  return map;
};

export const formatTime = (time, dateFormat) => {
  const today = startOfDay(getNow());
  const tomorrow = add(today, 1, 'day');
  const weekLater = add(today, 7, 'day');
  const day = startOfDay(time);

  if (isSame(day, today, 'day')) {
    return 'Today';
  } else if (isSame(day, tomorrow, 'day')) {
    return 'Tomorrow';
  } else if (isBefore(day, weekLater)) {
    // Within a week, show day name
    return format(time, 'dddd');
  } else {
    // Beyond a week, show month and day
    return format(time, dateFormat);
  }
};

export const calculateHourTimeline = (start, end, formatDayLabel) => {
  const hours = [];
  let current = start;
  let currentDay = null;

  while (isBefore(current, end)) {
    // Check if we're entering a new day
    const day = startOfDay(current);
    const isNewDay = !currentDay || !isSame(day, currentDay, 'day');

    if (isNewDay) {
      currentDay = day;
    }

    // Add day information to our hour object
    hours.push({
      time: current,
      isNewDay,
      dayLabel: formatDayLabel(current),
    });

    current = add(current, 1, 'hour');
  }
  return hours;
};

export const calculateNowPosition = (now, start, end) => {
  if (isBefore(now, start) || isAfter(now, end)) return -1;
  const minutesSinceStart = diff(now, start, 'minute');
  return (minutesSinceStart / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH;
};

export const calculateScrollPosition = (now, start) => {
  const roundedNow = roundToNearest(now, 30);
  const nowOffset = diff(roundedNow, start, 'minute');
  const scrollPosition =
    (nowOffset / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH - MINUTE_BLOCK_WIDTH;

  return Math.max(scrollPosition, 0);
};

export const matchChannelByTvgId = (channelIdByTvgId, channelById, tvgId) => {
  const channelIds = channelIdByTvgId.get(String(tvgId));
  if (!channelIds || channelIds.length === 0) {
    return null;
  }
  // Return the first channel that matches this TVG ID
  return channelById.get(channelIds[0]) || null;
};

export const fetchRules = async () => {
  return await API.listSeriesRules();
};

export const getRuleByProgram = (rules, program, epgSourceId = null) => {
  const matches = (rules || []).filter(
    (r) =>
      String(r.tvg_id) === String(program.tvg_id) &&
      (!r.title || r.title === program.title)
  );
  if (matches.length === 0) return undefined;
  if (epgSourceId != null && epgSourceId !== '') {
    const sourced = matches.find(
      (r) => String(r.epg_source_id) === String(epgSourceId)
    );
    if (sourced) return sourced;
    const unsourced = matches.find(
      (r) => r.epg_source_id == null || r.epg_source_id === ''
    );
    if (unsourced) return unsourced;
  }
  return matches[0];
};

export const createRecording = async (values) => {
  await API.createRecording(values);
};

export const createSeriesRule = async (values) => {
  await API.createSeriesRule(values);
};

export const calculateLeftScrollPosition = (program, start) => {
  const programStartMs = program.startMs ?? convertToMs(program.start_time);
  const startOffsetMinutes = (programStartMs - convertToMs(start)) / 60000;

  return (startOffsetMinutes / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH;
};

export const calculateDesiredScrollPosition = (leftPx) => {
  return Math.max(0, leftPx - 20);
};

export const calculateScrollPositionByTimeClick = (
  event,
  clickedTime,
  start
) => {
  const rect = event.currentTarget.getBoundingClientRect();
  const clickPositionX = event.clientX - rect.left;
  const percentageAcross = clickPositionX / rect.width;
  const minuteWithinHour = percentageAcross * 60;

  const snappedMinute = Math.round(minuteWithinHour / 15) * 15;

  const adjustedTime =
    snappedMinute === 60
      ? add(clickedTime, 1, 'hour').minute(0)
      : clickedTime.minute(snappedMinute);

  const snappedOffset = diff(adjustedTime, start, 'minute');
  return (snappedOffset / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH;
};

export const getGroupOptions = (channelGroups, guideChannels) => {
  const options = [{ value: 'all', label: 'All Channel Groups' }];

  if (channelGroups && guideChannels.length > 0) {
    // Get unique channel group IDs from the channels that have program data
    const usedGroupIds = new Set();
    guideChannels.forEach((channel) => {
      if (channel.channel_group_id) {
        usedGroupIds.add(channel.channel_group_id);
      }
    });
    // Only add groups that are actually used by channels in the guide
    Object.values(channelGroups)
      .filter((group) => usedGroupIds.has(group.id))
      .sort((a, b) => a.name.localeCompare(b.name)) // Sort alphabetically
      .forEach((group) => {
        options.push({
          value: group.id.toString(),
          label: group.name,
        });
      });
  }
  return options;
};

export const getProfileOptions = (profiles) => {
  const options = [{ value: 'all', label: 'All Profiles' }];

  if (profiles) {
    Object.values(profiles).forEach((profile) => {
      if (profile.id !== '0') {
        // Skip the 'All' default profile
        options.push({
          value: profile.id.toString(),
          label: profile.name,
        });
      }
    });
  }

  return options;
};

export const calcProgressPct = (nowMs, startMs, durationMs) => {
  const elapsedPx = (nowMs - startMs) * PX_PER_MS;
  const durationPx = durationMs * PX_PER_MS;
  const cardWidth = durationPx - PROGRAM_GAP_PX * 2;
  return Math.min(1, Math.max(0, (elapsedPx - PROGRAM_GAP_PX) / cardWidth));
};

export const formatSeasonEpisode = (season, episode) => {
  if (season != null && episode != null)
    return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
  if (season != null) return `S${String(season).padStart(2, '0')}`;
  if (episode != null) return `E${String(episode).padStart(2, '0')}`;
  return null;
};

export const deleteSeriesRuleByTvgId = async (tvg_id, title, epg_source_id) => {
  await API.deleteSeriesRule(tvg_id, title, epg_source_id);
};

export const evaluateSeriesRulesByTvgId = async (tvg_id) => {
  await API.evaluateSeriesRules(tvg_id);
};
