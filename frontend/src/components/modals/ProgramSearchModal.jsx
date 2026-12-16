import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  Flex,
  Group,
  Loader,
  Modal,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  Calendar,
  CircleDot,
  Info,
  Navigation,
  Search,
  X,
} from 'lucide-react';
import API from '../../api';
import { format, useDateTimeFormat } from '../../utils/dateTimeUtils';
import {
  formatDurationCompact,
  formatRelativeDayHeader,
  getSearchScopeBounds,
  normalizeEpgProgram,
  resolveProgramChannel,
} from '../../utils/epgProgramUtils';
import { getLocalDayStartMs } from '../../utils/guideWindow';

const overlayProps = { color: '#000', backgroundOpacity: 0.55, blur: 0 };

const SCOPE_OPTIONS = [
  { label: 'Next 7 days', value: 'week' },
  { label: 'Today', value: 'today' },
  { label: 'Tomorrow', value: 'tomorrow' },
  { label: 'Next 14 days', value: 'two_weeks' },
  { label: 'All', value: 'all' },
];

export default function ProgramSearchModal({
  opened,
  onClose,
  channels = [],
  channelById,
  channelIdByTvgId,
  recordingsByProgramId,
  canManage = false,
  onJumpToProgram,
  onSelectProgram,
  onRecordProgram,
}) {
  const [query, setQuery] = useState('');
  const [searchDescription, setSearchDescription] = useState(false);
  const [scope, setScope] = useState('week');
  const [channelFilter, setChannelFilter] = useState(null);
  const [results, setResults] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [nextPage, setNextPage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState(null);

  const { timeFormat, dateFormat } = useDateTimeFormat();

  const channelOptions = useMemo(() => {
    return channels.map((ch) => ({
      value: String(ch.id),
      label: ch.channel_number
        ? `${ch.channel_number} - ${ch.name}`
        : ch.name,
    }));
  }, [channels]);

  const executeSearch = useCallback(
    async (page = 1, append = false) => {
      const trimmed = query.trim();
      if (!trimmed && !channelFilter) {
        setResults([]);
        setTotalCount(0);
        setNextPage(null);
        setHasSearched(false);
        setError(null);
        return;
      }

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const params = new URLSearchParams();
        if (trimmed) {
          params.set('title', trimmed);
          if (searchDescription) {
            params.set('description', trimmed);
          }
        }
        if (channelFilter) {
          params.set('channel_id', String(channelFilter));
        }
        const { startAfter, startBefore } = getSearchScopeBounds(scope);
        if (startAfter) params.set('start_after', startAfter);
        if (startBefore) params.set('start_before', startBefore);
        params.set('page', String(page));
        params.set('page_size', '50');

        const response = await API.searchPrograms(params);
        const rawItems = Array.isArray(response?.results)
          ? response.results
          : [];
        const normalized = rawItems
          .map(normalizeEpgProgram)
          .filter(Boolean);

        setResults((prev) => (append ? [...prev, ...normalized] : normalized));
        setTotalCount(response?.count ?? normalized.length);
        setNextPage(response?.next ? page + 1 : null);
        setHasSearched(true);
      } catch (err) {
        console.error('Failed to search EPG programs:', err);
        setError('Failed to search programs.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [query, searchDescription, channelFilter, scope]
  );

  // Debounced search whenever query or filters change while modal is open
  useEffect(() => {
    if (!opened) return undefined;
    const trimmed = query.trim();
    if (!trimmed && !channelFilter) {
      setResults([]);
      setTotalCount(0);
      setNextPage(null);
      setHasSearched(false);
      return undefined;
    }

    const timer = setTimeout(() => {
      executeSearch(1, false);
    }, 300);
    return () => clearTimeout(timer);
  }, [opened, query, searchDescription, channelFilter, scope, executeSearch]);

  const nowMs = Date.now();

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      zIndex={9999}
      overlayProps={overlayProps}
      title={
        <Group gap="xs">
          <Calendar size={18} color="#3BA882" />
          <Text fw={600} size="lg">
            Search EPG Programs
          </Text>
        </Group>
      }
    >
      <Stack gap="sm">
        <Flex gap="xs" align="center" wrap="wrap">
          <TextInput
            placeholder="Search movie, show, sport, keyword..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') executeSearch(1, false);
            }}
            leftSection={<Search size={15} />}
            rightSection={
              query ? (
                <ActionIcon
                  size="sm"
                  variant="subtle"
                  color="gray"
                  aria-label="Clear program search"
                  onClick={() => setQuery('')}
                >
                  <X size={14} />
                </ActionIcon>
              ) : null
            }
            style={{ flex: 1, minWidth: 220 }}
            autoFocus
          />
          <Select
            placeholder="All channels"
            data={channelOptions}
            value={channelFilter}
            onChange={setChannelFilter}
            comboboxProps={{ zIndex: 10000 }}
            searchable
            clearable
            w={220}
          />
        </Flex>

        <Flex justify="space-between" align="center" wrap="wrap" gap="xs">
          <SegmentedControl
            size="xs"
            value={scope}
            onChange={setScope}
            data={SCOPE_OPTIONS}
          />
          <Checkbox
            size="xs"
            label="Also match description"
            checked={searchDescription}
            onChange={(e) => setSearchDescription(e.currentTarget.checked)}
          />
        </Flex>

        <Divider />

        {hasSearched && !loading && (
          <Text size="xs" c="dimmed">
            {totalCount} {totalCount === 1 ? 'program' : 'programs'} found
            {results.length < totalCount ? ` (showing ${results.length})` : ''}
          </Text>
        )}

        <ScrollArea h={420} offsetScrollbars>
          {loading ? (
            <Flex justify="center" align="center" h={220}>
              <Loader color="teal" size="md" />
            </Flex>
          ) : error ? (
            <Text c="red.4" size="sm" ta="center" py="xl">
              {error}
            </Text>
          ) : !hasSearched ? (
            <Text c="dimmed" size="sm" ta="center" py="xl">
              Enter a program title or choose a channel to browse upcoming
              airings across the week.
            </Text>
          ) : results.length === 0 ? (
            <Text c="dimmed" size="sm" ta="center" py="xl">
              No matching programs found in this time range.
            </Text>
          ) : (
            <Stack gap="xs">
              {results.map((program) => {
                const channel = resolveProgramChannel(
                  program,
                  channelById,
                  channelIdByTvgId
                );
                const isLive =
                  nowMs >= program.startMs && nowMs < program.endMs;
                const recording = recordingsByProgramId?.get(program.id);
                const durationLabel = formatDurationCompact(
                  program.startMs,
                  program.endMs
                );
                const dayHeader = formatRelativeDayHeader(
                  getLocalDayStartMs(program.startMs),
                  nowMs,
                  dateFormat
                );

                return (
                  <Box
                    key={`${program.id}-${program.start_time}`}
                    p="sm"
                    style={{
                      borderRadius: 8,
                      backgroundColor: isLive
                        ? 'rgba(59, 168, 130, 0.14)'
                        : 'rgba(255, 255, 255, 0.04)',
                      border: isLive
                        ? '1px solid rgba(59, 168, 130, 0.5)'
                        : '1px solid rgba(255, 255, 255, 0.08)',
                    }}
                  >
                    <Flex justify="space-between" align="flex-start" gap="sm">
                      <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                        <Group gap="xs" wrap="wrap">
                          <Text fw={600} size="sm" c="white">
                            {program.title}
                          </Text>
                          {program.seasonEpisodeLabel && (
                            <Badge size="xs" variant="light" color="teal">
                              {program.seasonEpisodeLabel}
                            </Badge>
                          )}
                          {isLive && (
                            <Badge size="xs" color="teal" variant="filled">
                              LIVE
                            </Badge>
                          )}
                          {recording && (
                            <Badge size="xs" color="red" variant="filled">
                              REC
                            </Badge>
                          )}
                        </Group>

                        {program.sub_title && (
                          <Text size="xs" c="gray.4">
                            {program.sub_title}
                          </Text>
                        )}

                        <Group gap="xs" wrap="wrap">
                          <Text size="xs" c="teal.3" fw={500}>
                            {dayHeader} • {format(program.startMs, timeFormat)}{' '}
                            – {format(program.endMs, timeFormat)}
                            {durationLabel ? ` (${durationLabel})` : ''}
                          </Text>
                          {channel && (
                            <Badge
                              size="xs"
                              variant="outline"
                              color="gray"
                            >
                              {channel.channel_number
                                ? `#${channel.channel_number} `
                                : ''}
                              {channel.name}
                            </Badge>
                          )}
                        </Group>

                        {program.description && (
                          <Text size="xs" c="dimmed" lineClamp={2}>
                            {program.description}
                          </Text>
                        )}
                      </Stack>

                      <Group gap={6} wrap="nowrap">
                        {onJumpToProgram && (
                          <Tooltip
                            label="Jump to this program in the grid"
                            zIndex={10000}
                          >
                            <Button
                              size="xs"
                              variant="light"
                              color="teal"
                              leftSection={<Navigation size={13} />}
                              onClick={() => {
                                onJumpToProgram(program, channel);
                                onClose();
                              }}
                            >
                              Grid
                            </Button>
                          </Tooltip>
                        )}
                        <Tooltip label="Program details" zIndex={10000}>
                          <ActionIcon
                            size="sm"
                            variant="subtle"
                            color="gray"
                            aria-label={`Details for ${program.title}`}
                            onClick={() => onSelectProgram?.(program, channel)}
                          >
                            <Info size={15} />
                          </ActionIcon>
                        </Tooltip>
                        {canManage && channel && (
                          <Tooltip label="Schedule recording" zIndex={10000}>
                            <ActionIcon
                              size="sm"
                              variant="subtle"
                              color="red"
                              aria-label={`Record ${program.title}`}
                              onClick={() =>
                                onRecordProgram?.(program, channel)
                              }
                            >
                              <CircleDot size={15} />
                            </ActionIcon>
                          </Tooltip>
                        )}
                      </Group>
                    </Flex>
                  </Box>
                );
              })}

              {nextPage && (
                <Button
                  variant="subtle"
                  color="teal"
                  loading={loadingMore}
                  onClick={() => executeSearch(nextPage, true)}
                >
                  Load more results
                </Button>
              )}
            </Stack>
          )}
        </ScrollArea>
      </Stack>
    </Modal>
  );
}
