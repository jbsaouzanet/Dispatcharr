// frontend/src/pages/Guide.js
import React, {
  useMemo,
  useState,
  useEffect,
  useRef,
  useCallback,
  Suspense,
} from 'react';
import useChannelsStore from '../store/channels';
import useLogosStore from '../store/logos';
import useVideoStore from '../store/useVideoStore';
import useSettingsStore from '../store/settings';
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Flex,
  Group,
  LoadingOverlay,
  Paper,
  Select,
  Switch,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import {
  Bookmark,
  CalendarSearch,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Pencil,
  RefreshCw,
  Search,
  Wand2,
  X,
} from 'lucide-react';
import {
  addGuideFilterPreset,
  deleteGuideFilterPreset,
  hasActiveGuideFilters,
  isPresetActive,
  loadGuideFilterPresets,
  renameGuideFilterPreset,
  resolvePresetFilters,
  saveGuideFilterPresets,
  suggestPresetName,
} from '../utils/guideFilterPresets';
import {
  findOverlappingRecordingsForProgram,
  getActiveRecordingWindows,
  scheduleRecordingWithConflictCheck,
} from '../utils/recordingConflicts';
import './guide.css';
import useEPGsStore from '../store/epgs';
import { useElementSize } from '@mantine/hooks';
import { VariableSizeList } from 'react-window';
import {
  buildChannelIdMap,
  calculateEarliestProgramStart,
  calculateEnd,
  calculateHourTimeline,
  calculateLatestProgramEnd,
  calculateNowPosition,
  calculateScrollPosition,
  calculateScrollPositionByTimeClick,
  calculateStart,
  CHANNEL_WIDTH,
  computeRowHeights,
  createRecording,
  createSeriesRule,
  fetchPrograms,
  fetchRules,
  filterGuideChannels,
  formatSeasonEpisode,
  formatTime,
  getGroupOptions,
  getProfileOptions,
  getRuleByProgram,
  groupGuideChannels,
  HOUR_WIDTH,
  mapGroupedProgramsByChannel,
  mapProgramsByChannel,
  mapRecordingsByProgramId,
  matchChannelByTvgId,
  MINUTE_BLOCK_WIDTH,
  MINUTE_INCREMENT,
  PROGRAM_GAP_PX,
  PROGRAM_HEIGHT,
  PX_PER_MS,
  calcProgressPct,
  sortChannels,
  evaluateSeriesRulesByTvgId,
} from '../utils/guideUtils';
import {
  KEEP_MS,
  MS_PER_HOUR,
  TIME_OF_DAY_PRESETS,
  appendWindowParams,
  cullProgramsToKeepWindow,
  getDayOptions,
  getInitialWindow,
  getLocalDayStartMs,
  getLocalDayTimeMs,
  getWindowForTarget,
  isTargetInLoadedWindow,
  mergeProgramsById,
  nextChunkBackward,
  nextChunkForward,
  shouldPrefetchBackward,
  shouldPrefetchForward,
  timelineOriginScrollDeltaPx,
  viewportTimeRange,
} from '../utils/guideWindow';
import API from '../api';
import { getShowVideoUrl } from '../utils/cards/RecordingCardUtils.js';
import {
  add,
  convertToMs,
  format,
  getNow,
  initializeTime,
  startOfDay,
  startOfHour,
  useDateTimeFormat,
} from '../utils/dateTimeUtils.js';
import GuideRow from '../components/GuideRow.jsx';
import HourTimeline from '../components/HourTimeline';
const ProgramRecordingModal = React.lazy(
  () => import('../components/forms/ProgramRecordingModal')
);
const SeriesRecordingModal = React.lazy(
  () => import('../components/forms/SeriesRecordingModal')
);
const ProgramDetailModal = React.lazy(
  () => import('../components/ProgramDetailModal')
);
const RecordingConflictModal = React.lazy(
  () => import('../components/forms/RecordingConflictModal')
);
const ProgramSearchModal = React.lazy(
  () => import('../components/modals/ProgramSearchModal')
);
const ChannelScheduleModal = React.lazy(
  () => import('../components/modals/ChannelScheduleModal')
);
const EpgMatchBySourceModal = React.lazy(
  () => import('../components/modals/EpgMatchBySourceModal')
);
import { showNotification } from '../utils/notificationUtils.js';
import {
  loadGroupVariantsEnabled,
  loadPreferredVariants,
  saveGroupVariantsEnabled,
  savePreferredVariant,
} from '../utils/guideVariantPrefs';
import ErrorBoundary from '../components/ErrorBoundary.jsx';
import useAuthStore from '../store/auth';
import { canManageDvr } from '../utils/dvrAccess';

export default function TVChannelGuide({ startDate, endDate }) {
  const [isChannelsLoading, setIsChannelsLoading] = useState(false);
  const [allowAllGroups, setAllowAllGroups] = useState(true);
  const MAX_ALL_CHANNELS = 99999;

  const recordings = useChannelsStore((s) => s.recordings);
  const channelGroups = useChannelsStore((s) => s.channelGroups);
  const profiles = useChannelsStore((s) => s.profiles);
  const [isProgramsLoading, setIsProgramsLoading] = useState(true);
  const authUser = useAuthStore((s) => s.user);
  const canManage = canManageDvr(authUser);

  const enableLogoRendering = useLogosStore((s) => s.enableLogoRendering);
  useEffect(() => {
    enableLogoRendering();
  }, [enableLogoRendering]);

  const tvgsById = useEPGsStore((s) => s.tvgsById);
  const epgs = useEPGsStore((s) => s.epgs);

  const [programs, setPrograms] = useState([]);
  const [guideChannels, setGuideChannels] = useState([]);
  // Contiguous program window loaded from the grid API (ms since epoch).
  const [loadedRange, setLoadedRange] = useState(null);
  const loadedRangeRef = useRef(null);
  const programProfileRef = useRef(null);
  const extendInflightRef = useRef({ forward: false, backward: false });
  const windowEpochRef = useRef(0);
  const [now, setNow] = useState(getNow());
  const [selectedProgram, setSelectedProgram] = useState(null);
  const [selectedChannel, setSelectedChannel] = useState(null);
  const [selectedFromAllChannels, setSelectedFromAllChannels] = useState(false);
  const [recordingForProgram, setRecordingForProgram] = useState(null);
  const [recordChoiceOpen, setRecordChoiceOpen] = useState(false);
  const [recordChoiceProgram, setRecordChoiceProgram] = useState(null);
  const [recordChoiceChannel, setRecordChoiceChannel] = useState(null);
  const [existingRuleMode, setExistingRuleMode] = useState(null);
  const [existingRule, setExistingRule] = useState(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rules, setRules] = useState([]);
  const [conflictState, setConflictState] = useState(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [initialScrollComplete, setInitialScrollComplete] = useState(false);
  const [programSearchOpen, setProgramSearchOpen] = useState(false);
  const [scheduleChannel, setScheduleChannel] = useState(null);
  const [dayStripOffset, setDayStripOffset] = useState(0);
  const [activeTargetMs, setActiveTargetMs] = useState(null);
  const [visibleRowRange, setVisibleRowRange] = useState({ start: 0, stop: 25 });
  const [refreshingEpg, setRefreshingEpg] = useState(false);
  const [matchEpgBySourceOpen, setMatchEpgBySourceOpen] = useState(false);
  const pendingJumpMsRef = useRef(null);
  const pendingJumpChannelIdRef = useRef(null);

  // New filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('all');
  const [selectedProfileId, setSelectedProfileId] = useState('all');
  const [filterPresets, setFilterPresets] = useState(() =>
    loadGuideFilterPresets()
  );
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [editingPresetId, setEditingPresetId] = useState(null);
  const [editingPresetName, setEditingPresetName] = useState('');
  const [groupVariantsEnabled, setGroupVariantsEnabled] = useState(() =>
    loadGroupVariantsEnabled()
  );
  const [preferredVariants, setPreferredVariants] = useState(() =>
    loadPreferredVariants()
  );

  const env_mode = useSettingsStore((s) => s.environment.env_mode);

  const guideRef = useRef(null);
  const timelineRef = useRef(null); // New ref for timeline scrolling
  const listRef = useRef(null);
  const tvGuideRef = useRef(null); // Ref for the main tv-guide wrapper
  const isSyncingScroll = useRef(false);
  const guideScrollLeftRef = useRef(0);
  const nowLineRef = useRef(null);
  const [settledScrollLeft, setSettledScrollLeft] = useState(0);
  const scrollDebounceRef = useRef(null);
  const {
    ref: guideContainerRef,
    width: guideWidth,
    height: guideHeight,
  } = useElementSize();

  // Decide if 'All Channel Groups' should be enabled (based on total channel count)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams();
        const ids = await API.getAllChannelIds(params);
        if (cancelled) {
          return;
        }

        const total = Array.isArray(ids)
          ? ids.length
          : (ids?.length ?? ids?.count ?? 0);
        setAllowAllGroups(total <= MAX_ALL_CHANNELS);
      } catch (e) {
        // If we cannot determine, keep current default (true)
        console.error('Failed to get total channel IDs', e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // If 'All' is not allowed, default to the first available group
  useEffect(() => {
    if (!allowAllGroups && selectedGroupId === 'all') {
      const firstGroup = Object.values(channelGroups).find(
        (g) => g?.hasChannels
      );
      if (firstGroup) {
        setSelectedGroupId(String(firstGroup.id));
      }
    }
  }, [allowAllGroups, channelGroups, selectedGroupId]);

  // Group changes are client-side when All is allowed; only refetch when the
  // forced single-group API path needs a different group.
  const groupRefetchKey = allowAllGroups ? 'all' : selectedGroupId;

  // Fetch channels on demand based on filters
  useEffect(() => {
    let cancelled = false;
    const loadGuideData = async () => {
      try {
        setIsChannelsLoading(true);
        const params = new URLSearchParams();
        // When All groups is allowed, fetch the whole profile-scoped channel
        // set and apply the group dropdown filter in the browser. Only ask the
        // API for a specific group when All is disabled (channel count above
        // MAX_ALL_CHANNELS).
        if (!allowAllGroups) {
          const group =
            selectedGroupId !== 'all'
              ? channelGroups[Number(selectedGroupId)]
              : Object.values(channelGroups).find((g) => g?.hasChannels);
          if (group?.name) params.set('channel_group', group.name);
        }

        // Profile filter (shared with the programs request so scopes match).
        const profileParam =
          selectedProfileId && selectedProfileId !== 'all'
            ? String(selectedProfileId)
            : null;
        if (profileParam) {
          params.set('channel_profile_id', profileParam);
        }

        // Search filter
        if (searchQuery && searchQuery.trim() !== '') {
          params.set('search', searchQuery.trim());
        }

        // Fetch channels and programs in parallel.
        const programParams = new URLSearchParams();
        if (profileParam) {
          programParams.set('channel_profile_id', profileParam);
        }
        const initialWindow = getInitialWindow(convertToMs(getNow()));
        appendWindowParams(
          programParams,
          initialWindow.startMs,
          initialWindow.endMs
        );
        programProfileRef.current = profileParam;
        extendInflightRef.current = { forward: false, backward: false };
        const loadEpoch = ++windowEpochRef.current;

        const [channels, programData] = await Promise.all([
          API.getChannelsSummary(params),
          fetchPrograms(programParams),
        ]);

        if (cancelled || windowEpochRef.current !== loadEpoch) return;

        setGuideChannels(sortChannels(channels || []));
        setPrograms(programData);
        loadedRangeRef.current = initialWindow;
        setLoadedRange(initialWindow);
      } catch (e) {
        if (cancelled) return;
        console.error('Failed to load guide data:', e);
      } finally {
        if (!cancelled) {
          setIsChannelsLoading(false);
          setIsProgramsLoading(false);
        }
      }
    };

    loadGuideData();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowAllGroups, channelGroups, searchQuery, selectedProfileId, groupRefetchKey]);

  // Apply filters when search, group, or profile changes
  const filteredChannels = useMemo(() => {
    if (!guideChannels.length) return [];

    return filterGuideChannels(
      guideChannels,
      searchQuery,
      selectedGroupId,
      selectedProfileId,
      profiles
    );
  }, [
    searchQuery,
    selectedGroupId,
    selectedProfileId,
    guideChannels,
    profiles,
  ]);

  const groupedChannels = useMemo(
    () =>
      groupGuideChannels(filteredChannels, tvgsById, epgs, {
        enabled: groupVariantsEnabled,
        preferredVariants,
      }),
    [filteredChannels, tvgsById, epgs, groupVariantsEnabled, preferredVariants]
  );

  const allGroupedChannels = useMemo(
    () =>
      groupGuideChannels(guideChannels, tvgsById, epgs, {
        enabled: groupVariantsEnabled,
        preferredVariants,
      }),
    [guideChannels, tvgsById, epgs, groupVariantsEnabled, preferredVariants]
  );

  const channelGroupByChannelId = useMemo(() => {
    const map = new Map();
    for (const entry of groupedChannels) {
      if (Array.isArray(entry.variantChannelIds)) {
        for (const id of entry.variantChannelIds) {
          if (id != null) map.set(String(id), entry);
        }
      } else if (entry.id != null) {
        map.set(String(entry.id), entry);
      }
    }
    return map;
  }, [groupedChannels]);

  const allChannelGroupByChannelId = useMemo(() => {
    const map = new Map();
    for (const entry of allGroupedChannels) {
      if (Array.isArray(entry.variantChannelIds)) {
        for (const id of entry.variantChannelIds) {
          if (id != null) map.set(String(id), entry);
        }
      } else if (entry.id != null) {
        map.set(String(entry.id), entry);
      }
    }
    return map;
  }, [allGroupedChannels]);

  const getGroupEntryForChannel = useCallback(
    (channel) => {
      if (!channel) return null;
      if (channel.isGroup !== undefined && Array.isArray(channel.variants)) {
        return channel;
      }
      if (channel.id == null) return null;
      const key = String(channel.id);
      return (
        channelGroupByChannelId.get(key) ||
        allChannelGroupByChannelId.get(key) ||
        null
      );
    },
    [channelGroupByChannelId, allChannelGroupByChannelId]
  );

  const resolveEpgSourceIdForChannel = useCallback(
    (channel) => {
      if (!channel) return null;
      const directSource = channel.epg_data_id
        ? tvgsById[channel.epg_data_id]?.epg_source
        : null;
      if (directSource != null && directSource !== '') {
        return directSource;
      }
      const resolveEntrySource = (entry) => {
        const epgDataId =
          entry?.epgChannel?.epg_data_id ??
          entry?.canonicalChannel?.epg_data_id;
        return epgDataId ? tvgsById[epgDataId]?.epg_source ?? null : null;
      };
      const groupEntry = getGroupEntryForChannel(channel);
      const groupSource = resolveEntrySource(groupEntry);
      if (groupSource != null && groupSource !== '') {
        return groupSource;
      }
      if (channel.id != null) {
        const allGroupEntry = allChannelGroupByChannelId.get(
          String(channel.id)
        );
        const allGroupSource = resolveEntrySource(allGroupEntry);
        if (allGroupSource != null && allGroupSource !== '') {
          return allGroupSource;
        }
      }
      return null;
    },
    [getGroupEntryForChannel, allChannelGroupByChannelId, tvgsById]
  );

  const searchModalChannels = useMemo(
    () =>
      groupVariantsEnabled
        ? allGroupedChannels.map(
            (entry) => entry.epgChannel || entry.canonicalChannel
          )
        : guideChannels,
    [groupVariantsEnabled, allGroupedChannels, guideChannels]
  );

  // Groups present on the loaded (profile-scoped) channels only.
  const groupOptions = useMemo(() => {
    const opts = getGroupOptions(channelGroups, guideChannels);
    if (!allowAllGroups) {
      return opts.filter((o) => o.value !== 'all');
    }
    return opts;
  }, [channelGroups, guideChannels, allowAllGroups]);

  // Drop a selected group that is no longer in the visible set (profile change).
  // Wait while channels for a newly selected profile are still loading so a
  // preset switching both profile and group does not drop the target group.
  useEffect(() => {
    if (isChannelsLoading || selectedGroupId === 'all') return;
    const stillVisible = groupOptions.some(
      (o) => o.value === String(selectedGroupId)
    );
    if (!stillVisible) {
      setSelectedGroupId('all');
    }
  }, [groupOptions, isChannelsLoading, selectedGroupId]);

  // Timeline follows the loaded grid window (now−1h → now+24h initially),
  // expanding slightly when programs overhang chunk edges. Align the display
  // origin to the hour so hour ticks match clock labels; API windows stay exact.
  const defaultStart = loadedRange
    ? initializeTime(loadedRange.startMs)
    : initializeTime(startDate || startOfDay(getNow()));
  const defaultEnd = loadedRange
    ? initializeTime(loadedRange.endMs)
    : endDate
      ? initializeTime(endDate)
      : add(defaultStart, 24, 'hour');

  // Expand timeline if needed based on actual earliest/ latest program
  const earliestProgramStart = useMemo(
    () => calculateEarliestProgramStart(programs, defaultStart),
    [programs, defaultStart]
  );

  const latestProgramEnd = useMemo(
    () => calculateLatestProgramEnd(programs, defaultEnd),
    [programs, defaultEnd]
  );

  const start = startOfHour(
    calculateStart(earliestProgramStart, defaultStart)
  );
  const end = calculateEnd(latestProgramEnd, defaultEnd);

  // Pre-compute timeline origin in ms for horizontal culling in GuideRow
  const timelineStartMs = useMemo(() => convertToMs(start), [start]);

  const channelIdByTvgId = useMemo(
    () => buildChannelIdMap(guideChannels, tvgsById, epgs),
    [guideChannels, tvgsById, epgs]
  );

  // Local map of channel id -> channel object for quick lookup
  const channelById = useMemo(() => {
    const map = new Map();
    for (const ch of guideChannels) {
      if (ch && ch.id !== undefined && ch.id !== null) {
        map.set(ch.id, ch);
      }
    }
    return map;
  }, [guideChannels]);

  const rawProgramsByChannelId = useMemo(
    () => mapProgramsByChannel(programs, channelIdByTvgId),
    [programs, channelIdByTvgId, now]
  );

  const programsByChannelId = useMemo(
    () => mapGroupedProgramsByChannel(rawProgramsByChannelId, groupedChannels),
    [rawProgramsByChannelId, groupedChannels]
  );

  const recordingsByProgramId = useMemo(
    () => mapRecordingsByProgramId(recordings),
    [recordings]
  );

  const recordingWindows = useMemo(
    () => getActiveRecordingWindows(recordings),
    [recordings]
  );

  const rowHeights = useMemo(
    () => computeRowHeights(groupedChannels),
    [groupedChannels]
  );

  const getItemSize = useCallback(
    (index) => rowHeights[index] ?? PROGRAM_HEIGHT,
    [rowHeights]
  );

  const { timeFormat, dateFormat, dateYearFormat } = useDateTimeFormat();

  // Format day label using relative terms when possible (Today, Tomorrow, etc)
  const formatDayLabel = useCallback(
    (time) => formatTime(time, dateFormat),
    [dateFormat]
  );

  // Hourly marks with day labels
  const hourTimeline = useMemo(
    () => calculateHourTimeline(start, end, formatDayLabel),
    [start, end, formatDayLabel]
  );

  useEffect(() => {
    const node = guideRef.current;
    if (!node) return undefined;

    const handleScroll = () => {
      if (isSyncingScroll.current) {
        return;
      }

      const { scrollLeft } = node;

      // Always sync if timeline is out of sync, even if ref matches
      if (
        timelineRef.current &&
        timelineRef.current.scrollLeft !== scrollLeft
      ) {
        isSyncingScroll.current = true;
        timelineRef.current.scrollLeft = scrollLeft;
        guideScrollLeftRef.current = scrollLeft;
        updateNowLine();
        requestAnimationFrame(() => {
          isSyncingScroll.current = false;
        });
      } else if (scrollLeft !== guideScrollLeftRef.current) {
        // Update ref even if timeline was already synced
        guideScrollLeftRef.current = scrollLeft;
        updateNowLine();
      }
    };

    node.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      node.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // Update "now" every 60 seconds (on a 24h guide, per-second is imperceptible)
  useEffect(() => {
    const interval = setInterval(() => {
      setNow(getNow());
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  // Recover from browser tab throttling — when the user returns to the tab,
  // force-refresh "now" so programs are remapped with current time values.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        setNow(getNow());
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () =>
      document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // Pixel offset for the "now" vertical line
  const nowPosition = useMemo(
    () => calculateNowPosition(now, start, end),
    [now, start, end]
  );

  // Keep timelineStartMs in a ref for real-time now-line calculation
  const timelineStartMsRef = useRef(timelineStartMs);
  timelineStartMsRef.current = timelineStartMs;

  // Update the now-line DOM element directly (no React re-render)
  // Uses Date.now() for sub-minute precision to stay aligned with progress bars
  const updateNowLine = useCallback(() => {
    if (nowLineRef.current) {
      const nowPx = (Date.now() - timelineStartMsRef.current) * PX_PER_MS;
      nowLineRef.current.style.left = `${Math.round(nowPx + CHANNEL_WIDTH - guideScrollLeftRef.current)}px`;
    }
    // Debounce horizontal culling update — fires 150ms after scrolling stops
    if (scrollDebounceRef.current) {
      clearTimeout(scrollDebounceRef.current);
    }
    scrollDebounceRef.current = setTimeout(() => {
      setSettledScrollLeft(guideScrollLeftRef.current);
    }, 150);
  }, []);

  // Advance now-line and all progress bars every second via direct DOM updates
  // (no React re-renders). Using a single Date.now() per tick keeps everything in sync.
  // Pixel positions are rounded to avoid sub-pixel rendering artifacts (line pulsing).
  // Progress bar scaleX is adjusted to account for the card's gap offset so the
  // fill edge aligns exactly with the now line on the timeline grid.
  useEffect(() => {
    const interval = setInterval(() => {
      const nowMs = Date.now();
      if (nowLineRef.current) {
        const nowPx = (nowMs - timelineStartMsRef.current) * PX_PER_MS;
        nowLineRef.current.style.left = `${Math.round(nowPx + CHANNEL_WIDTH - guideScrollLeftRef.current)}px`;
      }
      document.querySelectorAll('.guide-progress-fill').forEach((el) => {
        const startMs = Number(el.dataset.startMs);
        const endMs = Number(el.dataset.endMs);
        const durationMs = endMs - startMs;
        if (durationMs <= 0) return;
        el.style.transform = `scaleX(${calcProgressPct(nowMs, startMs, durationMs)})`;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  // Clear debounce timeout on unmount
  useEffect(() => {
    return () => {
      if (scrollDebounceRef.current) {
        clearTimeout(scrollDebounceRef.current);
      }
    };
  }, []);

  // Sync now-line whenever nowPosition changes (every 60s)
  useEffect(() => {
    updateNowLine();
  }, [nowPosition, updateNowLine]);

  useEffect(() => {
    const tvGuide = tvGuideRef.current;

    if (!tvGuide) return undefined;

    const handleContainerWheel = (event) => {
      const guide = guideRef.current;
      const timeline = timelineRef.current;

      if (!guide) {
        return;
      }

      if (event.deltaX !== 0 || (event.shiftKey && event.deltaY !== 0)) {
        event.preventDefault();
        event.stopPropagation();

        const delta = event.deltaX !== 0 ? event.deltaX : event.deltaY;
        const newScrollLeft = guide.scrollLeft + delta;

        // Set both guide and timeline scroll positions
        if (typeof guide.scrollTo === 'function') {
          guide.scrollTo({ left: newScrollLeft, behavior: 'auto' });
        } else {
          guide.scrollLeft = newScrollLeft;
        }

        // Also sync timeline immediately
        if (timeline) {
          if (typeof timeline.scrollTo === 'function') {
            timeline.scrollTo({ left: newScrollLeft, behavior: 'auto' });
          } else {
            timeline.scrollLeft = newScrollLeft;
          }
        }

        // Update the ref to keep state in sync
        guideScrollLeftRef.current = newScrollLeft;
        updateNowLine();
      }
    };

    tvGuide.addEventListener('wheel', handleContainerWheel, {
      passive: false,
      capture: true,
    });

    return () => {
      tvGuide.removeEventListener('wheel', handleContainerWheel, {
        capture: true,
      });
    };
  }, []);

  // Fallback: continuously monitor for any scroll changes
  useEffect(() => {
    let rafId = null;
    let lastCheck = 0;

    const checkSync = (timestamp) => {
      // Throttle to check every 100ms instead of every frame
      if (timestamp - lastCheck > 100) {
        const guide = guideRef.current;
        const timeline = timelineRef.current;

        if (guide && timeline && guide.scrollLeft !== timeline.scrollLeft) {
          timeline.scrollLeft = guide.scrollLeft;
          guideScrollLeftRef.current = guide.scrollLeft;
          updateNowLine();
        }
        lastCheck = timestamp;
      }

      rafId = requestAnimationFrame(checkSync);
    };

    rafId = requestAnimationFrame(checkSync);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  useEffect(() => {
    const tvGuide = tvGuideRef.current;
    if (!tvGuide) return;

    let lastTouchX = null;
    let isTouching = false;
    let rafId = null;
    let lastScrollLeft = 0;
    let stableFrames = 0;

    const syncScrollPositions = () => {
      const guide = guideRef.current;
      const timeline = timelineRef.current;

      if (!guide || !timeline) return false;

      const currentScroll = guide.scrollLeft;

      // Check if scroll position has changed
      if (currentScroll !== lastScrollLeft) {
        timeline.scrollLeft = currentScroll;
        guideScrollLeftRef.current = currentScroll;
        updateNowLine();
        lastScrollLeft = currentScroll;
        stableFrames = 0;
        return true; // Still scrolling
      } else {
        stableFrames++;
        return stableFrames < 10; // Continue for 10 stable frames to catch late updates
      }
    };

    const startPolling = () => {
      if (rafId) return; // Already polling

      const poll = () => {
        const shouldContinue = isTouching || syncScrollPositions();

        if (shouldContinue) {
          rafId = requestAnimationFrame(poll);
        } else {
          rafId = null;
        }
      };

      rafId = requestAnimationFrame(poll);
    };

    const handleTouchStart = (e) => {
      if (e.touches.length === 1) {
        const guide = guideRef.current;
        if (guide) {
          lastTouchX = e.touches[0].clientX;
          lastScrollLeft = guide.scrollLeft;
          isTouching = true;
          stableFrames = 0;
          startPolling();
        }
      }
    };

    const handleTouchMove = (e) => {
      if (!isTouching || e.touches.length !== 1) return;
      const guide = guideRef.current;
      if (!guide) return;

      const touchX = e.touches[0].clientX;
      const deltaX = lastTouchX - touchX;
      lastTouchX = touchX;

      if (Math.abs(deltaX) > 0) {
        guide.scrollLeft += deltaX;
      }
    };

    const handleTouchEnd = () => {
      isTouching = false;
      lastTouchX = null;
      // Polling continues until scroll stabilizes
    };

    tvGuide.addEventListener('touchstart', handleTouchStart, { passive: true });
    tvGuide.addEventListener('touchmove', handleTouchMove, { passive: false });
    tvGuide.addEventListener('touchend', handleTouchEnd, { passive: true });
    tvGuide.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      tvGuide.removeEventListener('touchstart', handleTouchStart);
      tvGuide.removeEventListener('touchmove', handleTouchMove);
      tvGuide.removeEventListener('touchend', handleTouchEnd);
      tvGuide.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);

  const syncScrollLeft = useCallback((nextLeft, behavior = 'auto') => {
    const guideNode = guideRef.current;
    const timelineNode = timelineRef.current;

    isSyncingScroll.current = true;

    if (guideNode) {
      if (typeof guideNode.scrollTo === 'function') {
        guideNode.scrollTo({ left: nextLeft, behavior });
      } else {
        guideNode.scrollLeft = nextLeft;
      }
    }

    if (timelineNode) {
      if (typeof timelineNode.scrollTo === 'function') {
        timelineNode.scrollTo({ left: nextLeft, behavior });
      } else {
        timelineNode.scrollLeft = nextLeft;
      }
    }

    guideScrollLeftRef.current = nextLeft;
    updateNowLine();

    requestAnimationFrame(() => {
      isSyncingScroll.current = false;
    });
  }, []);

  // Holds the scroll position to restore after a filter-induced remount.
  // null means "use the default scroll-to-now on first load".
  const savedScrollLeftRef = useRef(null);

  // When channels become empty (filter transition unmounts the list), save the
  // current scroll position so we can restore it once new channels arrive.
  // Only save if the initial scroll has already happened — otherwise the saved
  // position would be 0 (the DOM default) and we'd skip the scroll-to-now.
  useEffect(() => {
    if (groupedChannels.length === 0) {
      if (initialScrollComplete) {
        savedScrollLeftRef.current = guideScrollLeftRef.current;
      }
      setInitialScrollComplete(false);
    }
  }, [groupedChannels.length, initialScrollComplete]);

  // Scroll on initial load, pending day/program jump, or restore saved position.
  // Guard with guideRef.current — the VariableSizeList outer div is null while
  // unmounted, so we must wait until it remounts before calling syncScrollLeft.
  useEffect(() => {
    const hasDataOrSettledEmpty =
      programs.length > 0 || (!isProgramsLoading && Boolean(loadedRange));
    if (hasDataOrSettledEmpty && !initialScrollComplete && guideRef.current) {
      if (pendingJumpMsRef.current !== null) {
        const jumpScroll = Math.max(
          0,
          (pendingJumpMsRef.current - timelineStartMs) * PX_PER_MS -
            MINUTE_BLOCK_WIDTH
        );
        syncScrollLeft(jumpScroll);
        pendingJumpMsRef.current = null;
      } else if (savedScrollLeftRef.current !== null) {
        // Restore where the user was before the filter change
        syncScrollLeft(savedScrollLeftRef.current);
        savedScrollLeftRef.current = null;
      } else {
        // Genuine first load — scroll to current time
        syncScrollLeft(calculateScrollPosition(now, start));
      }

      if (pendingJumpChannelIdRef.current !== null && listRef.current) {
        const targetId = String(pendingJumpChannelIdRef.current);
        const chIndex = groupedChannels.findIndex(
          (ch) =>
            String(ch.id) === targetId ||
            ch.variantChannelIds?.some((id) => String(id) === targetId)
        );
        if (chIndex >= 0) {
          listRef.current.scrollToItem(chIndex, 'center');
        }
        pendingJumpChannelIdRef.current = null;
      }

      setInitialScrollComplete(true);
    }
  }, [
    programs,
    isProgramsLoading,
    loadedRange,
    start,
    timelineStartMs,
    now,
    initialScrollComplete,
    syncScrollLeft,
    groupedChannels,
  ]);

  // Warm-ahead: when the viewport nears a loaded edge, fetch the adjacent
  // 12h chunk (programs only). Soft-cull when span exceeds KEEP_MS.
  const extendProgramWindow = useCallback(
    async (direction) => {
      const range = loadedRangeRef.current;
      if (!range || !initialScrollComplete) return;
      if (extendInflightRef.current[direction]) return;

      const chunk =
        direction === 'forward'
          ? nextChunkForward(range.endMs)
          : nextChunkBackward(range.startMs);

      const epoch = windowEpochRef.current;
      extendInflightRef.current[direction] = true;
      try {
        const params = new URLSearchParams();
        const profileParam = programProfileRef.current;
        if (profileParam) {
          params.set('channel_profile_id', profileParam);
        }
        appendWindowParams(params, chunk.startMs, chunk.endMs);
        const incoming = await fetchPrograms(params);

        if (windowEpochRef.current !== epoch) return;

        const currentRange = loadedRangeRef.current;
        if (!currentRange) return;

        const guideNode = guideRef.current;
        const viewportWidth = guideNode?.clientWidth || guideWidth || 0;

        // Functional merge so concurrent forward/backward completes do not
        // clobber each other. Re-read loadedRange inside the updater for the
        // same reason. Scroll deltas use hour-aligned display origins so they
        // track the rendered timeline, not the exact API window.
        let originDelta = 0;
        let cullDelta = 0;
        let finalRange = null;

        setPrograms((prev) => {
          const base = loadedRangeRef.current || currentRange;
          const nextRange =
            direction === 'forward'
              ? {
                  startMs: base.startMs,
                  endMs: Math.max(base.endMs, chunk.endMs),
                }
              : {
                  startMs: Math.min(base.startMs, chunk.startMs),
                  endMs: base.endMs,
                };

          const displayBefore = convertToMs(startOfHour(base.startMs));
          const displayAfter = convertToMs(startOfHour(nextRange.startMs));
          originDelta =
            direction === 'backward'
              ? timelineOriginScrollDeltaPx(
                  displayBefore,
                  displayAfter,
                  PX_PER_MS
                )
              : 0;

          const scrollForViewport =
            direction === 'backward'
              ? guideScrollLeftRef.current + originDelta
              : guideScrollLeftRef.current;
          const view = viewportTimeRange(
            displayAfter,
            Math.max(0, scrollForViewport),
            viewportWidth,
            PX_PER_MS
          );

          const withIncoming = mergeProgramsById(prev, incoming || []);
          const culled = cullProgramsToKeepWindow(
            withIncoming,
            view.centerMs,
            KEEP_MS,
            nextRange.startMs,
            nextRange.endMs,
            convertToMs
          );
          finalRange = {
            startMs: culled.rangeStartMs,
            endMs: culled.rangeEndMs,
          };
          cullDelta = timelineOriginScrollDeltaPx(
            displayAfter,
            convertToMs(startOfHour(finalRange.startMs)),
            PX_PER_MS
          );
          loadedRangeRef.current = finalRange;
          return culled.programs;
        });

        if (!finalRange) return;
        setLoadedRange(finalRange);

        const totalDelta = originDelta + cullDelta;
        if (totalDelta !== 0) {
          requestAnimationFrame(() => {
            if (windowEpochRef.current !== epoch) return;
            syncScrollLeft(
              Math.max(0, guideScrollLeftRef.current + totalDelta)
            );
          });
        }
      } catch (e) {
        console.error(`Failed to extend guide window (${direction}):`, e);
      } finally {
        extendInflightRef.current[direction] = false;
      }
    },
    [guideWidth, initialScrollComplete, syncScrollLeft]
  );

  useEffect(() => {
    if (!initialScrollComplete || !loadedRange) return;

    const range = loadedRangeRef.current || loadedRange;
    const guideNode = guideRef.current;
    const viewportWidth = guideNode?.clientWidth || guideWidth || 0;
    // Prefer the live ref: settledScrollLeft can lag behind syncScrollLeft
    // on first paint and would falsely trigger a backward prefetch.
    const scrollLeft = guideScrollLeftRef.current;
    const view = viewportTimeRange(
      timelineStartMs,
      scrollLeft,
      viewportWidth,
      PX_PER_MS
    );

    if (shouldPrefetchForward(view.endMs, range.endMs)) {
      extendProgramWindow('forward');
    }
    if (
      shouldPrefetchBackward(view.startMs, range.startMs, scrollLeft)
    ) {
      extendProgramWindow('backward');
    }
  }, [
    settledScrollLeft,
    loadedRange,
    timelineStartMs,
    guideWidth,
    initialScrollComplete,
    extendProgramWindow,
  ]);

  const findChannelByTvgId = useCallback(
    (tvgId) => matchChannelByTvgId(channelIdByTvgId, channelById, tvgId),
    [channelById, channelIdByTvgId]
  );

  const openRecordChoice = useCallback(
    async (program, channel) => {
      const targetChannel =
        channel?.isGroup && channel.preferredChannel
          ? channel.preferredChannel
          : channel;
      setRecordChoiceProgram(program);
      setRecordChoiceChannel(targetChannel);
      setRecordChoiceOpen(true);
      try {
        const rules = await fetchRules();
        const epgSourceId = resolveEpgSourceIdForChannel(targetChannel);
        const rule = getRuleByProgram(rules, program, epgSourceId);
        setExistingRuleMode(rule ? rule.mode : null);
        setExistingRule(rule || null);
      } catch (error) {
        console.warn('Failed to fetch series rules metadata', error);
      }

      setRecordingForProgram(recordingsByProgramId.get(program.id) || null);
    },
    [recordingsByProgramId, resolveEpgSourceIdForChannel]
  );

  const recordOne = useCallback(async (program, channel) => {
    if (!channel) {
      showNotification({
        title: 'Unable to schedule recording',
        message: 'No channel found for this program.',
        color: 'red.6',
      });
      return;
    }

    const payload = {
      channel: `${channel.id}`,
      start_time: program.start_time,
      end_time: program.end_time,
      custom_properties: { program },
    };

    const result = await scheduleRecordingWithConflictCheck({
      payload,
      checkConflicts: API.checkRecordingConflicts,
      createRecordingFn: createRecording,
      onConflict: (conflictData, pendingPayload) => {
        setConflictState({
          conflictData,
          payload: pendingPayload,
          title: program.title,
        });
      },
    });
    if (!result.conflict) {
      showNotification({ title: 'Recording scheduled' });
    }
  }, []);

  const handleResolveConflict = useCallback(
    async (resolution) => {
      if (!conflictState) return;
      try {
        setResolvingConflict(true);
        await createRecording({
          ...conflictState.payload,
          conflict_resolution: resolution,
        });
        setConflictState(null);
        showNotification({ title: 'Recording scheduled' });
      } finally {
        setResolvingConflict(false);
      }
    },
    [conflictState]
  );

  const saveSeriesRule = useCallback(
    async (program, mode) => {
      const epgSourceId = resolveEpgSourceIdForChannel(recordChoiceChannel);
      await createSeriesRule({
        tvg_id: program.tvg_id,
        mode,
        title: program.title,
        ...(recordChoiceChannel?.id != null
          ? { channel_id: recordChoiceChannel.id }
          : {}),
        ...(epgSourceId != null && epgSourceId !== ''
          ? { epg_source_id: epgSourceId }
          : {}),
      });
      await evaluateSeriesRulesByTvgId(program.tvg_id);
      // recordings_refreshed WS event triggers the debounced fetchRecordings()
      showNotification({
        title: mode === 'new' ? 'Record new episodes' : 'Record all episodes',
      });
    },
    [recordChoiceChannel, resolveEpgSourceIdForChannel]
  );

  const openRules = useCallback(async () => {
    setRulesOpen(true);
    try {
      const r = await fetchRules();
      setRules(r);
    } catch (error) {
      console.warn('Failed to load series rules', error);
    }
  }, []);

  const showVideo = useVideoStore((s) => s.showVideo);

  const handleToggleGroupVariants = useCallback((event) => {
    const checked = event.currentTarget.checked;
    setGroupVariantsEnabled(checked);
    saveGroupVariantsEnabled(checked);
  }, []);

  const handleSelectVariant = useCallback((groupKey, variantChannel) => {
    if (groupKey && variantChannel?.id != null) {
      setPreferredVariants((prev) =>
        savePreferredVariant(prev, groupKey, variantChannel.id)
      );
    }
    if (variantChannel) {
      setSelectedChannel(variantChannel);
    }
  }, []);

  const handleLogoClick = useCallback(
    (channel, event, groupEntry = null) => {
      event.stopPropagation();

      if (groupEntry?.isGroup && groupEntry.groupKey && channel?.id != null) {
        setPreferredVariants((prev) =>
          savePreferredVariant(prev, groupEntry.groupKey, channel.id)
        );
      }

      showVideo(getShowVideoUrl(channel, env_mode), 'live', {
        name: channel.name,
      });
    },
    [env_mode, showVideo]
  );

  const handleChannelScheduleClick = useCallback(
    (channel) => {
      const groupEntry = getGroupEntryForChannel(channel);
      setScheduleChannel(
        groupEntry?.epgChannel ||
          groupEntry?.canonicalChannel ||
          channel?.epgChannel ||
          channel?.canonicalChannel ||
          channel
      );
    },
    [getGroupEntryForChannel]
  );

  const handleProgramClick = useCallback(
    (program, channel, event) => {
      event.stopPropagation();
      const baseChannel = channel || findChannelByTvgId(program.tvg_id);
      const groupEntry = getGroupEntryForChannel(baseChannel);
      setSelectedFromAllChannels(false);
      setSelectedProgram(program);
      setSelectedChannel(groupEntry?.preferredChannel || baseChannel);
      setRecordingForProgram(recordingsByProgramId.get(program.id) || null);
    },
    [findChannelByTvgId, getGroupEntryForChannel, recordingsByProgramId]
  );

  const handleCloseModal = useCallback(() => {
    setSelectedFromAllChannels(false);
    setSelectedProgram(null);
    setSelectedChannel(null);
    setRecordingForProgram(null);
  }, []);

  const jumpToTime = useCallback(
    async (targetMs, channelToScroll = null) => {
      if (!Number.isFinite(targetMs)) return;

      if (channelToScroll && listRef.current) {
        const targetId = String(channelToScroll.id);
        const chIndex = groupedChannels.findIndex(
          (ch) =>
            String(ch.id) === targetId ||
            ch.variantChannelIds?.some((id) => String(id) === targetId)
        );
        if (chIndex >= 0) {
          listRef.current.scrollToItem(chIndex, 'center');
        } else {
          pendingJumpChannelIdRef.current = channelToScroll.id;
        }
      }

      setActiveTargetMs(targetMs);

      const range = loadedRangeRef.current;
      if (isTargetInLoadedWindow(targetMs, range) && guideRef.current) {
        const targetScroll = Math.max(
          0,
          (targetMs - timelineStartMsRef.current) * PX_PER_MS -
            MINUTE_BLOCK_WIDTH
        );
        syncScrollLeft(targetScroll, 'smooth');
        return;
      }

      const epoch = ++windowEpochRef.current;
      extendInflightRef.current = { forward: false, backward: false };
      pendingJumpMsRef.current = targetMs;
      if (channelToScroll) {
        pendingJumpChannelIdRef.current = channelToScroll.id;
      }

      const nextWindow = getWindowForTarget(targetMs);
      setIsProgramsLoading(true);
      try {
        const params = new URLSearchParams();
        const profileParam = programProfileRef.current;
        if (profileParam) {
          params.set('channel_profile_id', profileParam);
        }
        appendWindowParams(params, nextWindow.startMs, nextWindow.endMs);
        const programData = await fetchPrograms(params);
        if (windowEpochRef.current !== epoch) return;

        loadedRangeRef.current = nextWindow;
        savedScrollLeftRef.current = null;
        setLoadedRange(nextWindow);
        setPrograms(programData || []);
        setInitialScrollComplete(false);
      } catch (e) {
        console.error('Failed to jump guide window:', e);
        pendingJumpMsRef.current = null;
      } finally {
        if (windowEpochRef.current === epoch) {
          setIsProgramsLoading(false);
        }
      }
    },
    [groupedChannels, syncScrollLeft]
  );

  const handleJumpToProgram = useCallback(
    (program, channel) => {
      const targetMs = program?.startMs ?? convertToMs(program?.start_time);
      if (Number.isFinite(targetMs)) {
        jumpToTime(targetMs, channel || null);
      }
    },
    [jumpToTime]
  );

  const stepByHours = useCallback(
    (hours) => {
      const nowMs = convertToMs(now);
      const anchorMs = initialScrollComplete
        ? timelineStartMsRef.current +
          guideScrollLeftRef.current / PX_PER_MS +
          MINUTE_INCREMENT * 60000
        : (activeTargetMs ?? nowMs);
      jumpToTime(anchorMs + hours * MS_PER_HOUR);
    },
    [activeTargetMs, initialScrollComplete, jumpToTime, now]
  );

  const scrollToNow = useCallback(() => {
    const nowMs = convertToMs(now);
    const range = loadedRangeRef.current;
    pendingJumpMsRef.current = null;
    pendingJumpChannelIdRef.current = null;
    setActiveTargetMs(null);
    setDayStripOffset(0);

    const nowOutsideLoaded =
      nowPosition < 0 ||
      !range ||
      nowMs < range.startMs ||
      nowMs >= range.endMs;

    if (!nowOutsideLoaded) {
      syncScrollLeft(calculateScrollPosition(now, start), 'smooth');
      return;
    }

    // Soft-cull (or a far scroll) dropped "now" out of the loaded window.
    // Reload the default around-now range, then let the scroll effect jump.
    (async () => {
      const epoch = ++windowEpochRef.current;
      extendInflightRef.current = { forward: false, backward: false };
      const initialWindow = getInitialWindow(nowMs);
      setIsProgramsLoading(true);
      try {
        const params = new URLSearchParams();
        const profileParam = programProfileRef.current;
        if (profileParam) {
          params.set('channel_profile_id', profileParam);
        }
        appendWindowParams(
          params,
          initialWindow.startMs,
          initialWindow.endMs
        );
        const programData = await fetchPrograms(params);
        if (windowEpochRef.current !== epoch) return;

        loadedRangeRef.current = initialWindow;
        savedScrollLeftRef.current = null;
        setLoadedRange(initialWindow);
        setPrograms(programData || []);
        setInitialScrollComplete(false);
      } catch (e) {
        console.error('Failed to reload guide window around now:', e);
      } finally {
        if (windowEpochRef.current === epoch) {
          setIsProgramsLoading(false);
        }
      }
    })();
  }, [now, nowPosition, start, syncScrollLeft]);

  const handleTimelineScroll = useCallback(() => {
    if (!timelineRef.current || isSyncingScroll.current) {
      return;
    }

    const nextLeft = timelineRef.current.scrollLeft;
    if (nextLeft === guideScrollLeftRef.current) {
      return;
    }

    guideScrollLeftRef.current = nextLeft;
    updateNowLine();

    isSyncingScroll.current = true;
    if (guideRef.current) {
      if (typeof guideRef.current.scrollTo === 'function') {
        guideRef.current.scrollTo({ left: nextLeft });
      } else {
        guideRef.current.scrollLeft = nextLeft;
      }
    }

    requestAnimationFrame(() => {
      isSyncingScroll.current = false;
    });
  }, []);

  const handleTimelineWheel = useCallback((event) => {
    if (!timelineRef.current) {
      return;
    }

    event.preventDefault();
    const scrollAmount = event.shiftKey ? 250 : 125;
    const delta = event.deltaY > 0 ? scrollAmount : -scrollAmount;
    timelineRef.current.scrollBy({ left: delta, behavior: 'smooth' });
  }, []);

  const handleTimeClick = useCallback(
    (clickedTime, event) => {
      syncScrollLeft(
        calculateScrollPositionByTimeClick(event, clickedTime, start),
        'smooth'
      );
    },
    [start, syncScrollLeft]
  );
  const renderProgram = useCallback(
    (program, channelStart = start, channel = null) => {
      const {
        programStart,
        programEnd,
        startMs: programStartMs,
        endMs: programEndMs,
        isLive,
        isPast,
      } = program;

      const startOffsetMinutes =
        (programStartMs - convertToMs(channelStart)) / 60000;
      const durationMinutes = (programEndMs - programStartMs) / 60000;
      const leftPx =
        (startOffsetMinutes / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH;

      const widthPx =
        (durationMinutes / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH -
        PROGRAM_GAP_PX * 2;

      const recording = recordingsByProgramId.get(program.id);
      const overlaps = recording
        ? []
        : findOverlappingRecordingsForProgram(
            program,
            recordingWindows,
            channel?.id
          );

      const programStartInView = leftPx + PROGRAM_GAP_PX;
      const programEndInView = leftPx + PROGRAM_GAP_PX + widthPx;
      const viewportLeft = guideScrollLeftRef.current;
      const startsBeforeView = programStartInView < viewportLeft;
      const extendsIntoView = programEndInView > viewportLeft;

      let textOffsetLeft = 0;
      if (startsBeforeView && extendsIntoView) {
        const visibleStart = Math.max(viewportLeft - programStartInView, 0);
        const maxOffset = widthPx - 200;
        textOffsetLeft = Math.min(visibleStart, maxOffset);
      }

      const seasonEpisodeLabel = formatSeasonEpisode(
        program.season,
        program.episode
      );
      return (
        <Box
          className="guide-program-container"
          key={`${channel?.id || 'unknown'}-${program.id || `${program.tvg_id}-${program.start_time}`}`}
          style={{ cursor: 'pointer', zIndex: 5 }}
          pos="absolute"
          left={leftPx + PROGRAM_GAP_PX}
          top={0}
          w={widthPx}
          h={PROGRAM_HEIGHT - 4}
          onClick={(event) => handleProgramClick(program, channel, event)}
        >
          <Paper
            elevation={2}
            className={`guide-program ${isLive ? 'live' : isPast ? 'past' : 'not-live'}`}
            title={
              overlaps.length > 0
                ? `Conflit potentiel (1 session max) : ${overlaps.map((o) => o.title).join(', ')}`
                : undefined
            }
            style={{
              overflow: 'hidden',
              flexDirection: 'column',
              justifyContent: 'flex-start',
              backgroundColor: isLive
                ? '#18181B'
                : isPast
                  ? '#27272A'
                  : '#2c5282',
              ...(overlaps.length > 0 && !isPast
                ? {
                    borderLeft: '3px solid #EA580C',
                    backgroundImage:
                      'repeating-linear-gradient(-45deg, rgba(234, 88, 12, 0.12), rgba(234, 88, 12, 0.12) 6px, transparent 6px, transparent 12px)',
                  }
                : {}),
            }}
            w={'100%'}
            h={'100%'}
            pos="relative"
            display={'flex'}
            p={8}
            c={isPast ? '#a0aec0' : '#fff'}
          >
            <Box
              style={{
                transform: `translateX(${textOffsetLeft}px)`,
                transition: 'transform 0.1s ease-out',
                display: 'flex',
                flexDirection: 'column',
                justifyContent:
                  program.sub_title || program.description
                    ? 'space-between'
                    : 'flex-start',
                flex: '1 1 0',
                minHeight: 0,
                overflow: 'hidden',
              }}
            >
              {/* Row 1: Title with recording indicator */}
              <Text
                component="div"
                size="md"
                style={{
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                  overflow: 'hidden',
                }}
                fw={'bold'}
              >
                <Group gap="xs" wrap="nowrap">
                  {recording && (
                    <div
                      style={{
                        borderRadius: '50%',
                        width: '10px',
                        height: '10px',
                        display: 'flex',
                        flexShrink: 0,
                        backgroundColor: 'red',
                      }}
                    ></div>
                  )}
                  {program.title}
                </Group>
              </Text>

              {/* Row 2: S/E badge + Subtitle or description fallback */}
              {(seasonEpisodeLabel ||
                program.sub_title ||
                program.description) && (
                <Group
                  gap={4}
                  wrap="nowrap"
                  style={{ overflow: 'hidden', minWidth: 0 }}
                >
                  {seasonEpisodeLabel && (
                    <Badge
                      size="xs"
                      variant="light"
                      color="cyan"
                      styles={{
                        root: {
                          backgroundColor: 'rgba(20,90,110,0.55)',
                          flexShrink: 0,
                        },
                      }}
                    >
                      {seasonEpisodeLabel}
                    </Badge>
                  )}
                  {(program.sub_title || program.description) && (
                    <Text
                      size="xs"
                      fs={program.sub_title ? 'italic' : 'normal'}
                      style={{
                        whiteSpace: 'nowrap',
                        textOverflow: 'ellipsis',
                        overflow: 'hidden',
                        minWidth: 0,
                      }}
                      c={isPast ? '#718096' : '#e2e8f0'}
                    >
                      {program.sub_title || program.description}
                    </Text>
                  )}
                </Group>
              )}

              {/* Row 3: Time + LIVE/NEW badges */}
              <Group gap={4} wrap="nowrap" style={{ overflow: 'hidden' }}>
                <Text
                  size="sm"
                  style={{
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  {format(programStart, timeFormat)} -{' '}
                  {format(programEnd, timeFormat)}
                </Text>
                {program.is_live && (
                  <Badge
                    size="xs"
                    variant="light"
                    color="red"
                    styles={{
                      root: {
                        backgroundColor: 'rgba(120,20,20,0.55)',
                        flexShrink: 0,
                      },
                    }}
                  >
                    LIVE
                  </Badge>
                )}
                {program.is_new && (
                  <Badge
                    size="xs"
                    variant="light"
                    color="green"
                    styles={{
                      root: {
                        backgroundColor: 'rgba(20,100,20,0.55)',
                        flexShrink: 0,
                      },
                    }}
                  >
                    NEW
                  </Badge>
                )}
              </Group>
            </Box>

            {/* Progress bar for currently-airing programs — updated every second via DOM */}
            {isLive &&
              (() => {
                const durationMs = programEndMs - programStartMs;
                if (durationMs <= 0) return null;
                const initialPct = calcProgressPct(
                  Date.now(),
                  programStartMs,
                  durationMs
                );
                return (
                  <Box
                    pos="absolute"
                    bottom={0}
                    left={0}
                    right={0}
                    h={4}
                    style={{
                      backgroundColor: 'rgba(255, 255, 255, 0.1)',
                      borderRadius: '0 0 8px 8px',
                      overflow: 'hidden',
                    }}
                  >
                    <Box
                      className="guide-progress-fill"
                      data-start-ms={programStartMs}
                      data-end-ms={programEndMs}
                      h="100%"
                      style={{
                        width: '100%',
                        backgroundColor: 'rgba(255, 255, 255, 0.5)',
                        borderRadius: '0 0 0 8px',
                        transformOrigin: 'left',
                        transform: `scaleX(${initialPct})`,
                      }}
                    />
                  </Box>
                );
              })()}
          </Paper>
        </Box>
      );
    },
    [handleProgramClick, recordingsByProgramId, start, timeFormat]
  );

  const contentWidth = useMemo(
    () => hourTimeline.length * HOUR_WIDTH + CHANNEL_WIDTH,
    [hourTimeline]
  );

  const virtualizedHeight = useMemo(() => guideHeight || 600, [guideHeight]);

  const virtualizedWidth = useMemo(() => {
    if (guideWidth) {
      return guideWidth;
    }
    if (typeof window !== 'undefined') {
      return Math.min(window.innerWidth, contentWidth);
    }
    return contentWidth;
  }, [guideWidth, contentWidth]);

  const itemKey = useCallback(
    (index) =>
      groupedChannels[index]?.groupKey ?? groupedChannels[index]?.id ?? index,
    [groupedChannels]
  );

  const listData = useMemo(
    () => ({
      filteredChannels: groupedChannels,
      programsByChannelId,
      rowHeights,
      renderProgram,
      handleLogoClick,
      handleChannelScheduleClick,
      contentWidth,
      guideScrollLeftRef,
      viewportWidth:
        guideWidth ||
        (typeof window !== 'undefined' ? window.innerWidth : 1200),
      timelineStartMs,
      settledScrollLeft, // triggers row re-renders after scrolling stops
    }),
    [
      groupedChannels,
      programsByChannelId,
      rowHeights,
      renderProgram,
      handleLogoClick,
      handleChannelScheduleClick,
      contentWidth,
      guideWidth,
      timelineStartMs,
      settledScrollLeft,
    ]
  );

  useEffect(() => {
    if (listRef.current) {
      listRef.current.resetAfterIndex(0, true);
    }
  }, [rowHeights]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollToItem(0);
    }
  }, [searchQuery, selectedGroupId, selectedProfileId]);

  // Create profile options for dropdown
  const profileOptions = useMemo(() => getProfileOptions(profiles), [profiles]);

  const nowMs = convertToMs(now);
  const dayOptions = useMemo(
    () => getDayOptions(nowMs, 7, dayStripOffset),
    [nowMs, dayStripOffset]
  );

  const activeDayStartMs = useMemo(() => {
    const refMs =
      activeTargetMs !== null && !initialScrollComplete
        ? activeTargetMs
        : initialScrollComplete
          ? timelineStartMs + settledScrollLeft / PX_PER_MS + 30 * 60000
          : nowMs;
    return getLocalDayStartMs(refMs);
  }, [
    activeTargetMs,
    initialScrollComplete,
    timelineStartMs,
    settledScrollLeft,
    nowMs,
  ]);

  const activeTimePresetId = useMemo(() => {
    const refMs =
      activeTargetMs !== null && !initialScrollComplete
        ? activeTargetMs
        : initialScrollComplete
          ? timelineStartMs + settledScrollLeft / PX_PER_MS + 30 * 60000
          : nowMs;
    let bestId = null;
    let bestDiff = 90 * 60 * 1000;
    for (const preset of TIME_OF_DAY_PRESETS) {
      const presetMs = getLocalDayTimeMs(
        activeDayStartMs,
        preset.hour,
        preset.minute
      );
      const d = Math.abs(refMs - presetMs);
      if (d <= bestDiff) {
        bestDiff = d;
        bestId = preset.id;
      }
    }
    return bestId;
  }, [
    activeDayStartMs,
    activeTargetMs,
    initialScrollComplete,
    timelineStartMs,
    settledScrollLeft,
    nowMs,
  ]);

  const visibleViewportProgramCount = useMemo(() => {
    if (isProgramsLoading || !groupedChannels.length) return -1;
    const viewportWidth = guideWidth || 1200;
    const viewStartMs = timelineStartMs + settledScrollLeft / PX_PER_MS;
    const viewEndMs = viewStartMs + viewportWidth / PX_PER_MS;
    const sliceStart = Math.max(0, visibleRowRange.start);
    const sliceEnd = Math.min(groupedChannels.length, visibleRowRange.stop + 1);
    let count = 0;
    for (let i = sliceStart; i < sliceEnd; i++) {
      const ch = groupedChannels[i];
      const chProgs = programsByChannelId.get(ch?.id);
      if (!chProgs?.length) continue;
      for (const p of chProgs) {
        if (p.endMs > viewStartMs && p.startMs < viewEndMs) {
          count++;
        }
      }
    }
    return count;
  }, [
    isProgramsLoading,
    groupedChannels,
    visibleRowRange,
    guideWidth,
    timelineStartMs,
    settledScrollLeft,
    programsByChannelId,
  ]);

  const activeEpgSources = useMemo(
    () =>
      Object.values(epgs || {}).filter(
        (s) => s && s.is_active !== false && s.source_type !== 'dummy'
      ),
    [epgs]
  );

  const epgCoverageSummary = useMemo(() => {
    if (!activeEpgSources.length) return 'No active XMLTV/SD EPG source';
    return activeEpgSources
      .map((s) => {
        const updated = s.updated_at
          ? format(s.updated_at, `${dateFormat} ${timeFormat}`)
          : 'never';
        return `${s.name} (${s.status || 'idle'}, updated ${updated})${s.last_message ? `: ${s.last_message}` : ''}`;
      })
      .join(' • ');
  }, [activeEpgSources, dateFormat, timeFormat]);

  const handleRefreshEpgSources = useCallback(async () => {
    if (!activeEpgSources.length || refreshingEpg) return;
    setRefreshingEpg(true);
    try {
      await Promise.all(
        activeEpgSources.map((src) => API.refreshEPG(src.id, true))
      );
      showNotification({
        title: 'EPG refresh started',
        message: `Refreshing ${activeEpgSources.map((s) => s.name).join(', ')}...`,
      });
    } catch (e) {
      console.error('Failed to trigger EPG refresh:', e);
    } finally {
      setRefreshingEpg(false);
    }
  }, [activeEpgSources, refreshingEpg]);

  // Clear all filters
  const clearFilters = () => {
    setSearchQuery('');
    setSelectedGroupId('all');
    setSelectedProfileId('all');
  };

  const currentFilters = useMemo(
    () => ({ searchQuery, selectedGroupId, selectedProfileId }),
    [searchQuery, selectedGroupId, selectedProfileId]
  );

  const filtersActive = useMemo(
    () => hasActiveGuideFilters(currentFilters),
    [currentFilters]
  );

  const updatePresets = useCallback((nextPresets) => {
    setFilterPresets(nextPresets);
    saveGuideFilterPresets(nextPresets);
  }, []);

  const openSavePreset = useCallback(() => {
    setPresetNameDraft(
      suggestPresetName({
        ...currentFilters,
        channelGroups,
        profiles,
        existingCount: filterPresets.length,
      })
    );
    setIsSavingPreset(true);
  }, [channelGroups, currentFilters, filterPresets.length, profiles]);

  const confirmSavePreset = useCallback(() => {
    const { presets: next, preset } = addGuideFilterPreset(filterPresets, {
      name: presetNameDraft,
      ...currentFilters,
    });
    if (!preset) return;
    updatePresets(next);
    setIsSavingPreset(false);
    setPresetNameDraft('');
  }, [currentFilters, filterPresets, presetNameDraft, updatePresets]);

  const applyPreset = useCallback(
    (preset) => {
      const resolved = resolvePresetFilters(preset, {
        channelGroups,
        profiles,
        allowAllGroups,
      });
      setSearchQuery(resolved.searchQuery);
      setSelectedProfileId(resolved.selectedProfileId);
      setSelectedGroupId(resolved.selectedGroupId);
    },
    [allowAllGroups, channelGroups, profiles]
  );

  const startRenamePreset = useCallback((preset, event) => {
    event?.stopPropagation?.();
    setEditingPresetId(preset.id);
    setEditingPresetName(preset.name);
  }, []);

  const confirmRenamePreset = useCallback(() => {
    if (!editingPresetId) return;
    const next = renameGuideFilterPreset(
      filterPresets,
      editingPresetId,
      editingPresetName
    );
    updatePresets(next);
    setEditingPresetId(null);
    setEditingPresetName('');
  }, [editingPresetId, editingPresetName, filterPresets, updatePresets]);

  const handleDeletePreset = useCallback(
    (id, event) => {
      event?.stopPropagation?.();
      updatePresets(deleteGuideFilterPreset(filterPresets, id));
      if (editingPresetId === id) {
        setEditingPresetId(null);
        setEditingPresetName('');
      }
    },
    [editingPresetId, filterPresets, updatePresets]
  );

  // Handle group selection changes, ensuring null becomes 'all'
  const handleGroupChange = (value) => {
    setSelectedGroupId(value || 'all');
  };

  // Handle profile selection changes, ensuring null becomes 'all'
  const handleProfileChange = (value) => {
    setSelectedProfileId(value || 'all');
  };

  const handleClearSearchQuery = () => {
    setSearchQuery('');
  };
  const handleChangeSearchQuery = (e) => {
    setSearchQuery(e.target.value);
  };

  return (
    <Box
      ref={tvGuideRef}
      className="tv-guide"
      display="flex"
      style={{
        overflow: 'hidden',
        flexDirection: 'column',
      }}
      w={'100%'}
      h={'100vh'}
      c="#ffffff"
      ff={'Roboto, sans-serif'}
    >
      {/* Sticky top bar */}
      <Flex
        direction="column"
        style={{
          zIndex: 1000,
          position: 'sticky',
          flexShrink: 0,
        }}
        c="#ffffff"
        p={'10px 20px'}
        top={0}
      >
        {/* Title and current time */}
        <Flex justify="space-between" align="center" mb={10} wrap="wrap" gap="sm">
          <Group gap="sm" align="center">
            <Title order={3} fw={'bold'}>
              TV Guide
            </Title>
            <Button
              size="xs"
              variant="light"
              color="teal"
              leftSection={<CalendarSearch size={14} />}
              onClick={() => setProgramSearchOpen(true)}
            >
              Search Programs
            </Button>
            <Tooltip label={epgCoverageSummary}>
              <Badge
                size="sm"
                variant="light"
                color={
                  isProgramsLoading
                    ? 'gray'
                    : visibleViewportProgramCount === 0
                      ? 'orange'
                      : 'teal'
                }
              >
                {isProgramsLoading
                  ? 'Loading EPG...'
                  : visibleViewportProgramCount === 0
                    ? '0 programs in view'
                    : `${programs.length.toLocaleString()} EPG loaded`}
              </Badge>
            </Tooltip>
            {canManage && activeEpgSources.length > 0 && (
              <>
                <Tooltip label={`Refresh EPG (${activeEpgSources.map((s) => s.name).join(', ')})`}>
                  <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="teal"
                    aria-label="Refresh EPG sources"
                    onClick={handleRefreshEpgSources}
                    disabled={refreshingEpg}
                  >
                    <RefreshCw size={14} />
                  </ActionIcon>
                </Tooltip>
                <Tooltip label="Match channels to an EPG source">
                  <Button
                    size="xs"
                    variant="subtle"
                    color="teal"
                    leftSection={<Wand2 size={13} />}
                    onClick={() => setMatchEpgBySourceOpen(true)}
                  >
                    Match EPG
                  </Button>
                </Tooltip>
              </>
            )}
          </Group>
          <Flex align="center" gap="xs" wrap="wrap">
            <Text mr={6}>
              {format(now, `dddd, ${dateYearFormat} • ${timeFormat}`)}
            </Text>
            <Tooltip label="Back 24 hours">
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                px={8}
                onClick={() => stepByHours(-24)}
              >
                -24h
              </Button>
            </Tooltip>
            <Tooltip label="Back 3 hours">
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                px={8}
                onClick={() => stepByHours(-3)}
              >
                -3h
              </Button>
            </Tooltip>
            <Tooltip label="Jump to current time">
              <ActionIcon
                onClick={scrollToNow}
                variant="filled"
                size="md"
                radius="xl"
                color="teal"
              >
                <Clock size={16} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Forward 3 hours">
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                px={8}
                onClick={() => stepByHours(3)}
              >
                +3h
              </Button>
            </Tooltip>
            <Tooltip label="Forward 24 hours">
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                px={8}
                onClick={() => stepByHours(24)}
              >
                +24h
              </Button>
            </Tooltip>
          </Flex>
        </Flex>

        {/* Day & Time-of-day quick jump strip */}
        <Flex
          justify="space-between"
          align="center"
          wrap="wrap"
          gap="xs"
          mb={10}
          data-testid="guide-day-nav"
        >
          <Flex align="center" gap={6} wrap="wrap">
            <Tooltip label="Previous days">
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label="Previous days"
                onClick={() => setDayStripOffset((d) => Math.max(-7, d - 7))}
                disabled={dayStripOffset <= -7}
              >
                <ChevronLeft size={14} />
              </ActionIcon>
            </Tooltip>
            {dayOptions.map((day) => {
              const active = day.dayStartMs === activeDayStartMs;
              return (
                <Button
                  key={day.offset}
                  size="xs"
                  radius="xl"
                  variant={active ? 'filled' : 'light'}
                  color={active ? 'teal' : 'gray'}
                  onClick={() => {
                    if (day.isToday) {
                      scrollToNow();
                    } else {
                      const targetHour = day.offset > 0 ? 8 : 12;
                      jumpToTime(
                        getLocalDayTimeMs(day.dayStartMs, targetHour, 0)
                      );
                    }
                  }}
                >
                  {day.label}
                </Button>
              );
            })}
            <Tooltip label="Next week">
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label="Next days"
                onClick={() => setDayStripOffset((d) => Math.min(28, d + 7))}
                disabled={dayStripOffset >= 28}
              >
                <ChevronRight size={14} />
              </ActionIcon>
            </Tooltip>
          </Flex>

          <Flex align="center" gap={6} wrap="wrap">
            {TIME_OF_DAY_PRESETS.map((preset) => {
              const isPresetActive = activeTimePresetId === preset.id;
              return (
                <Tooltip
                  key={preset.id}
                  label={`Jump to ${preset.label} (${String(preset.hour).padStart(2, '0')}:${String(preset.minute).padStart(2, '0')})`}
                >
                  <Button
                    size="xs"
                    variant={isPresetActive ? 'filled' : 'light'}
                    color={isPresetActive ? 'teal' : 'gray'}
                    style={{ flexShrink: 0 }}
                    onClick={() =>
                      jumpToTime(
                        getLocalDayTimeMs(
                          activeDayStartMs,
                          preset.hour,
                          preset.minute
                        )
                      )
                    }
                  >
                    {preset.id === 'primetime' ? 'Prime 20:30' : preset.label}
                  </Button>
                </Tooltip>
              );
            })}
          </Flex>
        </Flex>

        {/* Filter controls */}
        <Flex gap="sm" align="center" wrap="wrap">
          <TextInput
            placeholder="Search channels..."
            value={searchQuery}
            onChange={handleChangeSearchQuery}
            style={{ flex: '1 1 180px', maxWidth: '240px', minWidth: '150px' }}
            leftSection={<Search size={16} />}
            rightSection={
              searchQuery ? (
                <ActionIcon
                  onClick={handleClearSearchQuery}
                  variant="subtle"
                  color="gray"
                  size="sm"
                >
                  <X size={14} />
                </ActionIcon>
              ) : null
            }
          />

          <Select
            placeholder="Filter by group"
            data={groupOptions}
            value={selectedGroupId}
            onChange={handleGroupChange} // Use the new handler
            style={{ flex: '1 1 160px', maxWidth: '220px', minWidth: '140px' }}
            clearable={allowAllGroups} // Allow clearing the selection
          />

          <Select
            placeholder="Filter by profile"
            data={profileOptions}
            value={selectedProfileId}
            onChange={handleProfileChange} // Use the new handler
            style={{ flex: '1 1 140px', maxWidth: '180px', minWidth: '130px' }}
            clearable={true} // Allow clearing the selection
          />

          {filtersActive && (
            <>
              <Button
                variant="subtle"
                onClick={clearFilters}
                size="sm"
                style={{ flexShrink: 0 }}
              >
                Clear Filters
              </Button>
              {!isSavingPreset && (
                <Tooltip label="Save current filters as a quick preset">
                  <Button
                    variant="light"
                    color="teal"
                    size="sm"
                    style={{ flexShrink: 0 }}
                    leftSection={<Bookmark size={14} />}
                    onClick={openSavePreset}
                  >
                    Save Filter
                  </Button>
                </Tooltip>
              )}
            </>
          )}

          {canManage && (
            <Button
              variant="filled"
              size="sm"
              onClick={openRules}
              style={{
                backgroundColor: '#245043',
                flexShrink: 0,
              }}
              bd={'1px solid #3BA882'}
              color="#FFFFFF"
            >
              Series Rules
            </Button>
          )}

          <Switch
            size="sm"
            color="teal"
            label="Group qualities"
            checked={groupVariantsEnabled}
            onChange={handleToggleGroupVariants}
            data-testid="group-variants-toggle"
            style={{ flexShrink: 0 }}
          />

          <Tooltip
            label={`${groupedChannels.length} ${groupedChannels.length === 1 ? 'channel' : 'channels'} (${filteredChannels.length} streams)`}
            disabled={
              !groupVariantsEnabled ||
              groupedChannels.length >= filteredChannels.length
            }
          >
            <Text size="sm" c="dimmed" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              {groupedChannels.length}{' '}
              {groupedChannels.length === 1 ? 'channel' : 'channels'}
            </Text>
          </Tooltip>
        </Flex>

        {(isSavingPreset || filterPresets.length > 0) && (
          <Flex
            gap="xs"
            align="center"
            wrap="wrap"
            mt="xs"
            data-testid="guide-filter-presets"
          >
            {isSavingPreset && (
              <Flex gap="xs" align="center">
                <TextInput
                  size="xs"
                  w="190px"
                  placeholder="Preset name..."
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      confirmSavePreset();
                    } else if (e.key === 'Escape') {
                      setIsSavingPreset(false);
                    }
                  }}
                />
                <Button
                  size="xs"
                  color="teal"
                  disabled={!presetNameDraft.trim()}
                  onClick={confirmSavePreset}
                >
                  Save
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  color="gray"
                  onClick={() => setIsSavingPreset(false)}
                >
                  Cancel
                </Button>
              </Flex>
            )}

            {filterPresets.map((preset) => {
              const active = isPresetActive(preset, currentFilters);
              if (editingPresetId === preset.id) {
                return (
                  <Flex key={preset.id} gap={4} align="center">
                    <TextInput
                      size="xs"
                      w="150px"
                      placeholder="Rename preset..."
                      value={editingPresetName}
                      onChange={(e) => setEditingPresetName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          confirmRenamePreset();
                        } else if (e.key === 'Escape') {
                          setEditingPresetId(null);
                        }
                      }}
                    />
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="teal"
                      aria-label={`Confirm rename ${preset.name}`}
                      onClick={confirmRenamePreset}
                    >
                      <Check size={12} />
                    </ActionIcon>
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="gray"
                      aria-label={`Cancel rename ${preset.name}`}
                      onClick={() => setEditingPresetId(null)}
                    >
                      <X size={12} />
                    </ActionIcon>
                  </Flex>
                );
              }

              return (
                <Flex
                  key={preset.id}
                  align="center"
                  gap={2}
                  style={{
                    borderRadius: '16px',
                    border: active
                      ? '1px solid #3BA882'
                      : '1px solid rgba(255, 255, 255, 0.16)',
                    backgroundColor: active ? '#245043' : 'rgba(255, 255, 255, 0.06)',
                    padding: '2px 6px 2px 2px',
                  }}
                >
                  <Button
                    size="xs"
                    variant="subtle"
                    color={active ? 'teal' : 'gray'}
                    onClick={() => applyPreset(preset)}
                    style={{
                      color: '#ffffff',
                      height: '24px',
                      paddingInline: '8px',
                    }}
                  >
                    {preset.name}
                  </Button>
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="gray"
                    aria-label={`Rename preset ${preset.name}`}
                    onClick={(e) => startRenamePreset(preset, e)}
                  >
                    <Pencil size={11} />
                  </ActionIcon>
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="gray"
                    aria-label={`Delete preset ${preset.name}`}
                    onClick={(e) => handleDeletePreset(preset.id, e)}
                  >
                    <X size={12} />
                  </ActionIcon>
                </Flex>
              );
            })}
          </Flex>
        )}
      </Flex>

      {/* Guide container with headers and scrollable content */}
      <Box
        style={{
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
        }}
        display={'flex'}
      >
        {/* Logo header - Sticky, non-scrollable */}
        <Box
          style={{
            zIndex: 100,
            position: 'sticky',
          }}
          display={'flex'}
          top={0}
        >
          {/* Logo header cell - sticky in both directions */}
          <Box
            style={{
              flexShrink: 0,
              backgroundColor: '#18181B',
              borderBottom: '1px solid #27272A',
              borderRight: '1px solid #27272A', // Increased border width
              zIndex: 200,
            }}
            w={CHANNEL_WIDTH}
            miw={CHANNEL_WIDTH}
            h={'40px'}
            pos="sticky"
            left={0}
          />

          {/* Timeline header with its own scrollbar */}
          <Box
            style={{
              flex: 1,
              overflow: 'hidden',
            }}
            pos="relative"
          >
            <Box
              ref={timelineRef}
              className="guide-timeline-scroll"
              style={{
                overflowX: 'auto',
                overflowY: 'hidden',
              }}
              pos="relative"
              onScroll={handleTimelineScroll}
              onWheel={handleTimelineWheel} // Add wheel event handler
            >
              <Box
                style={{
                  backgroundColor: '#1E2A27',
                  borderBottom: '1px solid #27272A',
                }}
                display={'flex'}
                w={hourTimeline.length * HOUR_WIDTH}
                pos="relative"
              >
                <HourTimeline
                  hourTimeline={hourTimeline}
                  timeFormat={timeFormat}
                  formatDayLabel={formatDayLabel}
                  handleTimeClick={handleTimeClick}
                />
              </Box>
            </Box>
          </Box>
        </Box>

        {/* Main scrollable container for program content */}
        <Box
          ref={guideContainerRef}
          style={{
            flex: 1,
            overflow: 'hidden',
          }}
          pos="relative"
        >
          <LoadingOverlay visible={isProgramsLoading || isChannelsLoading} />
          {!isProgramsLoading && visibleViewportProgramCount === 0 && (
            <Flex
              align="center"
              gap="sm"
              wrap="wrap"
              pos="absolute"
              top={16}
              left="50%"
              style={{
                transform: 'translateX(-50%)',
                zIndex: 45,
                maxWidth: '90%',
                backgroundColor: 'rgba(24, 24, 27, 0.96)',
                border: '1px solid rgba(251, 146, 60, 0.55)',
                borderRadius: 10,
                padding: '10px 16px',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
              }}
            >
              <Text size="xs" c="gray.2">
                No EPG programs available for these channels in this time window.
                {activeEpgSources.length > 0
                  ? ` (${activeEpgSources.map((s) => s.name).join(', ')})`
                  : ''}
              </Text>
              <Group gap="xs">
                {canManage && activeEpgSources.length > 0 && (
                  <Button
                    size="xs"
                    variant="light"
                    color="orange"
                    leftSection={<RefreshCw size={12} />}
                    loading={refreshingEpg}
                    style={{ flexShrink: 0 }}
                    onClick={handleRefreshEpgSources}
                  >
                    Refresh EPG
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="light"
                  color="teal"
                  style={{ flexShrink: 0 }}
                  onClick={scrollToNow}
                >
                  Back to Now
                </Button>
              </Group>
            </Flex>
          )}
          {nowPosition >= 0 && (
            <Box
              ref={nowLineRef}
              style={{
                backgroundColor: '#38b2ac',
                zIndex: 15,
                pointerEvents: 'none',
                left: `${((Date.now() - timelineStartMs) / 60000 / MINUTE_INCREMENT) * MINUTE_BLOCK_WIDTH + CHANNEL_WIDTH - guideScrollLeftRef.current}px`,
              }}
              pos="absolute"
              top={0}
              bottom={0}
              w={'2px'}
            >
              {/* Now-marker triangle at top of line */}
              <Box
                pos="absolute"
                top={-1}
                style={{
                  transform: 'translateX(-6px)',
                  width: 0,
                  height: 0,
                  borderLeft: '7px solid transparent',
                  borderRight: '7px solid transparent',
                  borderTop: '9px solid #38b2ac',
                  filter: 'drop-shadow(0 1px 3px rgba(56, 178, 172, 0.5))',
                }}
              />
            </Box>
          )}

          {groupedChannels.length > 0 ? (
            <VariableSizeList
              className="guide-list-outer"
              height={virtualizedHeight}
              width={virtualizedWidth}
              itemCount={groupedChannels.length}
              itemSize={getItemSize}
              estimatedItemSize={PROGRAM_HEIGHT}
              itemKey={itemKey}
              itemData={listData}
              ref={listRef}
              outerRef={guideRef}
              overscanCount={3}
              onItemsRendered={({ visibleStartIndex, visibleStopIndex }) => {
                setVisibleRowRange((prev) =>
                  prev.start === visibleStartIndex &&
                  prev.stop === visibleStopIndex
                    ? prev
                    : { start: visibleStartIndex, stop: visibleStopIndex }
                );
              }}
            >
              {GuideRow}
            </VariableSizeList>
          ) : (
            <Box p={'30px'} ta="center" color="#a0aec0">
              <Text size="lg">No channels match your filters</Text>
              <Button variant="subtle" onClick={clearFilters} mt={10}>
                Clear Filters
              </Button>
            </Box>
          )}
        </Box>
      </Box>

      {/* Record choice modal */}
      {recordChoiceOpen && recordChoiceProgram && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            <ProgramRecordingModal
              opened={recordChoiceOpen}
              onClose={() => setRecordChoiceOpen(false)}
              program={recordChoiceProgram}
              recording={recordingForProgram}
              existingRuleMode={existingRuleMode}
              existingRule={existingRule}
              channelId={recordChoiceChannel?.id}
              epgSourceId={resolveEpgSourceIdForChannel(recordChoiceChannel)}
              onRecordOne={() =>
                recordOne(recordChoiceProgram, recordChoiceChannel)
              }
              onRecordSeriesAll={() =>
                saveSeriesRule(recordChoiceProgram, 'all')
              }
              onRecordSeriesNew={() =>
                saveSeriesRule(recordChoiceProgram, 'new')
              }
              onExistingRuleModeChange={setExistingRuleMode}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Series rules modal */}
      {rulesOpen && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            <SeriesRecordingModal
              opened={rulesOpen}
              onClose={() => setRulesOpen(false)}
              rules={rules}
              onRulesUpdate={setRules}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Program detail modal */}
      {selectedProgram && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            {(() => {
              const selectedGroupEntry =
                (selectedFromAllChannels && selectedChannel?.id != null
                  ? allChannelGroupByChannelId.get(String(selectedChannel.id))
                  : null) || getGroupEntryForChannel(selectedChannel);
              return (
                <ProgramDetailModal
                  program={selectedProgram}
                  channel={selectedChannel}
                  variants={selectedGroupEntry?.variants}
                  preferredChannelId={
                    selectedGroupEntry?.preferredChannel?.id ??
                    selectedChannel?.id
                  }
                  onSelectVariant={(variantChannel) =>
                    handleSelectVariant(
                      selectedGroupEntry?.groupKey,
                      variantChannel
                    )
                  }
                  recording={recordingForProgram}
                  opened={!!selectedProgram}
                  onClose={handleCloseModal}
                  onRecord={
                    canManage
                      ? (program, targetChannel) =>
                          openRecordChoice(
                            program,
                            targetChannel || selectedChannel
                          )
                      : undefined
                  }
                />
              );
            })()}
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Single-session DVR conflict modal */}
      {conflictState && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            <RecordingConflictModal
              opened={!!conflictState}
              onClose={() => setConflictState(null)}
              conflictData={conflictState.conflictData}
              programTitle={conflictState.title}
              onResolve={handleResolveConflict}
              submitting={resolvingConflict}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Multi-day EPG program search modal */}
      {programSearchOpen && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            <ProgramSearchModal
              opened={programSearchOpen}
              onClose={() => setProgramSearchOpen(false)}
              channels={searchModalChannels}
              channelById={channelById}
              channelIdByTvgId={channelIdByTvgId}
              recordingsByProgramId={recordingsByProgramId}
              canManage={canManage}
              onJumpToProgram={handleJumpToProgram}
              onSelectProgram={(program, channel) => {
                const baseChannel = channel || findChannelByTvgId(program.tvg_id);
                const groupEntry =
                  (baseChannel?.id != null
                    ? allChannelGroupByChannelId.get(String(baseChannel.id))
                    : null) || getGroupEntryForChannel(baseChannel);
                setSelectedFromAllChannels(true);
                setSelectedProgram(program);
                setSelectedChannel(groupEntry?.preferredChannel || baseChannel);
                setRecordingForProgram(
                  recordingsByProgramId.get(program.id) || null
                );
              }}
              onRecordProgram={(program, channel) => {
                const groupEntry =
                  (channel?.id != null
                    ? allChannelGroupByChannelId.get(String(channel.id))
                    : null) || getGroupEntryForChannel(channel);
                openRecordChoice(
                  program,
                  groupEntry?.preferredChannel || channel
                );
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* 7-day vertical schedule modal for a single channel */}
      {scheduleChannel && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            <ChannelScheduleModal
              opened={!!scheduleChannel}
              onClose={() => setScheduleChannel(null)}
              channel={scheduleChannel}
              tvgsById={tvgsById}
              epgs={epgs}
              recordingsByProgramId={recordingsByProgramId}
              canManage={canManage}
              onJumpToProgram={handleJumpToProgram}
              onSelectProgram={(program, channel) => {
                const baseChannel = channel || scheduleChannel;
                const groupEntry = getGroupEntryForChannel(baseChannel);
                setSelectedFromAllChannels(false);
                setSelectedProgram(program);
                setSelectedChannel(groupEntry?.preferredChannel || baseChannel);
                setRecordingForProgram(
                  recordingsByProgramId.get(program.id) || null
                );
              }}
              onRecordProgram={(program, channel) => {
                const baseChannel = channel || scheduleChannel;
                const groupEntry = getGroupEntryForChannel(baseChannel);
                openRecordChoice(
                  program,
                  groupEntry?.preferredChannel || baseChannel
                );
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {/* Match EPG by source modal */}
      {matchEpgBySourceOpen && (
        <ErrorBoundary inline>
          <Suspense fallback={<LoadingOverlay />}>
            <EpgMatchBySourceModal
              opened={matchEpgBySourceOpen}
              onClose={() => setMatchEpgBySourceOpen(false)}
              onMatched={async () => {
                await useEPGsStore.getState().fetchEPGData();
                scrollToNow();
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </Box>
  );
}
