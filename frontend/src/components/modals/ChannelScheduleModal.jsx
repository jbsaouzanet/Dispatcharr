import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  Group,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  CalendarDays,
  CircleDot,
  Info,
  Navigation,
  Play,
  Search,
  X,
} from 'lucide-react';
import API from '../../api';
import LazyLogo from '../LazyLogo';
import fallbackLogo from '../../images/logo.png';
import { format, useDateTimeFormat } from '../../utils/dateTimeUtils';
import {
  formatDurationCompact,
  groupProgramsByLocalDay,
  normalizeEpgProgram,
} from '../../utils/epgProgramUtils';
import { MS_PER_HOUR, appendWindowParams } from '../../utils/guideWindow';
import useVideoStore from '../../store/useVideoStore';
import useSettingsStore from '../../store/settings';
import { getShowVideoUrl } from '../../utils/cards/RecordingCardUtils';

const overlayProps = { color: '#000', backgroundOpacity: 0.55, blur: 0 };
const MS_PER_DAY = 24 * MS_PER_HOUR;

export default function ChannelScheduleModal({
  opened,
  onClose,
  channel,
  tvgsById = {},
  epgs = {},
  recordingsByProgramId,
  canManage = false,
  onJumpToProgram,
  onSelectProgram,
  onRecordProgram,
}) {
  const [programs, setPrograms] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selectedDayKey, setSelectedDayKey] = useState('all');
  const [filterText, setFilterText] = useState('');

  const { timeFormat, dateFormat } = useDateTimeFormat();
  const showVideo = useVideoStore((s) => s.showVideo);
  const env_mode = useSettingsStore((s) => s.environment.env_mode);

  const loadChannelSchedule = useCallback(async () => {
    if (!channel) return;
    setLoading(true);
    setError(null);

    const nowMs = Date.now();
    const startAfter = new Date(nowMs - 2 * MS_PER_HOUR).toISOString();
    const startBefore = new Date(nowMs + 14 * MS_PER_DAY).toISOString();

    try {
      const params = new URLSearchParams();
      params.set('channel_id', String(channel.id));
      params.set('start_after', startAfter);
      params.set('start_before', startBefore);
      params.set('page_size', '500');

      const response = await API.searchPrograms(params);
      let items = Array.isArray(response?.results) ? response.results : [];

      // Dummy EPG sources generate programs dynamically via `/api/epg/grid/`
      // rather than storing rows in ProgramData. Fall back to the grid API.
      if (items.length === 0) {
        const tvgRecord = channel.epg_data_id
          ? tvgsById[channel.epg_data_id]
          : null;
        const epgSource = tvgRecord?.epg_source
          ? epgs[tvgRecord.epg_source]
          : null;
        const expectedTvgId =
          epgSource?.source_type === 'dummy'
            ? channel.uuid
            : (tvgRecord?.tvg_id ?? channel.uuid);

        const gridParams = new URLSearchParams();
        appendWindowParams(
          gridParams,
          nowMs - 2 * MS_PER_HOUR,
          nowMs + 7 * MS_PER_DAY
        );
        const gridData = await API.getGrid(gridParams);
        if (Array.isArray(gridData)) {
          items = gridData.filter(
            (p) => String(p.tvg_id) === String(expectedTvgId)
          );
        }
      }

      setPrograms(items.map(normalizeEpgProgram).filter(Boolean));
    } catch (err) {
      console.error('Failed to load channel 7-day schedule:', err);
      setError('Failed to load channel schedule.');
    } finally {
      setLoading(false);
    }
  }, [channel, tvgsById, epgs]);

  useEffect(() => {
    if (!opened || !channel) return;
    setSelectedDayKey('all');
    setFilterText('');
    loadChannelSchedule();
  }, [opened, channel, loadChannelSchedule]);

  const nowMs = Date.now();

  const dayGroups = useMemo(
    () => groupProgramsByLocalDay(programs, nowMs, dateFormat),
    [programs, nowMs, dateFormat]
  );

  const visibleGroups = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return dayGroups
      .filter(
        (group) => selectedDayKey === 'all' || group.dayKey === selectedDayKey
      )
      .map((group) => {
        if (!q) return group;
        const matched = group.programs.filter(
          (p) =>
            p.title?.toLowerCase().includes(q) ||
            p.sub_title?.toLowerCase().includes(q) ||
            p.description?.toLowerCase().includes(q)
        );
        return { ...group, programs: matched };
      })
      .filter((group) => group.programs.length > 0);
  }, [dayGroups, selectedDayKey, filterText]);

  const handleWatchLive = useCallback(() => {
    if (!channel) return;
    showVideo(getShowVideoUrl(channel, env_mode), 'live', {
      name: channel.name,
    });
    onClose();
  }, [channel, env_mode, showVideo, onClose]);

  if (!channel) return null;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      zIndex={9999}
      overlayProps={overlayProps}
      title={
        <Group gap="sm">
          <Box
            w={36}
            h={28}
            style={{
              backgroundColor: 'rgba(255,255,255,0.09)',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 3,
            }}
          >
            <LazyLogo
              logoId={channel.logo_id}
              alt={channel.name}
              fallbackSrc={fallbackLogo}
              style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
            />
          </Box>
          <Box>
            <Group gap={6}>
              <CalendarDays size={16} color="#3BA882" />
              <Text fw={600} size="md">
                {channel.channel_number ? `#${channel.channel_number} ` : ''}
                {channel.name}
              </Text>
            </Group>
            <Text size="xs" c="dimmed">
              Upcoming TV schedule ({programs.length} programs)
            </Text>
          </Box>
        </Group>
      }
    >
      <Stack gap="sm">
        <Flex gap="xs" align="center" justify="space-between" wrap="wrap">
          <TextInput
            placeholder="Filter channel schedule..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            leftSection={<Search size={14} />}
            rightSection={
              filterText ? (
                <ActionIcon
                  size="sm"
                  variant="subtle"
                  color="gray"
                  aria-label="Clear schedule filter"
                  onClick={() => setFilterText('')}
                >
                  <X size={13} />
                </ActionIcon>
              ) : null
            }
            size="xs"
            style={{ flex: 1, minWidth: 200 }}
          />
          <Button
            size="xs"
            variant="light"
            color="teal"
            leftSection={<Play size={13} />}
            onClick={handleWatchLive}
          >
            Watch Live
          </Button>
        </Flex>

        {dayGroups.length > 0 && (
          <Flex gap={6} wrap="wrap">
            <Button
              size="xs"
              radius="xl"
              variant={selectedDayKey === 'all' ? 'filled' : 'light'}
              color={selectedDayKey === 'all' ? 'teal' : 'gray'}
              onClick={() => setSelectedDayKey('all')}
            >
              All Days
            </Button>
            {dayGroups.map((group) => {
              const active = selectedDayKey === group.dayKey;
              return (
                <Button
                  key={group.dayKey}
                  size="xs"
                  radius="xl"
                  variant={active ? 'filled' : 'light'}
                  color={active ? 'teal' : 'gray'}
                  onClick={() => setSelectedDayKey(group.dayKey)}
                >
                  {group.dayLabel}
                </Button>
              );
            })}
          </Flex>
        )}

        <Divider />

        <ScrollArea h={440} offsetScrollbars>
          {loading ? (
            <Flex justify="center" align="center" h={240}>
              <Loader color="teal" size="md" />
            </Flex>
          ) : error ? (
            <Text c="red.4" size="sm" ta="center" py="xl">
              {error}
            </Text>
          ) : visibleGroups.length === 0 ? (
            <Text c="dimmed" size="sm" ta="center" py="xl">
              No upcoming program data available for this channel.
            </Text>
          ) : (
            <Stack gap="md">
              {visibleGroups.map((group) => (
                <Box key={group.dayKey}>
                  <Text
                    size="xs"
                    fw={700}
                    tt="uppercase"
                    c="teal.4"
                    mb={6}
                    style={{ letterSpacing: '0.04em' }}
                  >
                    {group.dayLabel}
                  </Text>
                  <Stack gap={6}>
                    {group.programs.map((program) => {
                      const isLive =
                        nowMs >= program.startMs && nowMs < program.endMs;
                      const isPast = nowMs >= program.endMs;
                      const recording = recordingsByProgramId?.get(program.id);
                      const durationLabel = formatDurationCompact(
                        program.startMs,
                        program.endMs
                      );

                      return (
                        <Flex
                          key={`${program.id}-${program.start_time}`}
                          justify="space-between"
                          align="flex-start"
                          gap="sm"
                          p="xs"
                          style={{
                            borderRadius: 8,
                            opacity: isPast ? 0.6 : 1,
                            backgroundColor: isLive
                              ? 'rgba(59, 168, 130, 0.14)'
                              : 'rgba(255, 255, 255, 0.04)',
                            border: isLive
                              ? '1px solid rgba(59, 168, 130, 0.5)'
                              : '1px solid rgba(255, 255, 255, 0.07)',
                          }}
                        >
                          <Box miw={115} style={{ flexShrink: 0 }}>
                            <Text size="xs" fw={600} c="teal.3">
                              {format(program.startMs, timeFormat)} –{' '}
                              {format(program.endMs, timeFormat)}
                            </Text>
                            {durationLabel && (
                              <Text size="xs" c="dimmed">
                                {durationLabel}
                              </Text>
                            )}
                          </Box>

                          <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
                            <Group gap={6} wrap="wrap">
                              <Text size="sm" fw={600} c="white">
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
                            {program.description && (
                              <Text size="xs" c="dimmed" lineClamp={2}>
                                {program.description}
                              </Text>
                            )}
                          </Stack>

                          <Group gap={4} wrap="nowrap">
                            {onJumpToProgram && (
                              <Tooltip label="Jump to grid" zIndex={10000}>
                                <ActionIcon
                                  size="sm"
                                  variant="subtle"
                                  color="teal"
                                  aria-label={`Jump to ${program.title} in grid`}
                                  onClick={() => {
                                    onJumpToProgram(program, channel);
                                    onClose();
                                  }}
                                >
                                  <Navigation size={14} />
                                </ActionIcon>
                              </Tooltip>
                            )}
                            <Tooltip label="Program details" zIndex={10000}>
                              <ActionIcon
                                size="sm"
                                variant="subtle"
                                color="gray"
                                aria-label={`Details for ${program.title}`}
                                onClick={() =>
                                  onSelectProgram?.(program, channel)
                                }
                              >
                                <Info size={14} />
                              </ActionIcon>
                            </Tooltip>
                            {canManage && (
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
                                  <CircleDot size={14} />
                                </ActionIcon>
                              </Tooltip>
                            )}
                          </Group>
                        </Flex>
                      );
                    })}
                  </Stack>
                </Box>
              ))}
            </Stack>
          )}
        </ScrollArea>
      </Stack>
    </Modal>
  );
}
