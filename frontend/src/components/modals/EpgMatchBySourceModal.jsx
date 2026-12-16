import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  Flex,
  Group,
  Modal,
  MultiSelect,
  Radio,
  ScrollArea,
  Select,
  Stack,
  Text,
} from '@mantine/core';
import { Eye, Wand2 } from 'lucide-react';
import API from '../../api';
import useEPGsStore from '../../store/epgs';
import useChannelsStore from '../../store/channels';
import { showNotification } from '../../utils/notificationUtils';

const overlayProps = { color: '#000', backgroundOpacity: 0.55, blur: 0 };

const EpgMatchBySourceModal = ({
  opened,
  onClose,
  selectedChannelIds = [],
  onMatched,
}) => {
  const epgs = useEPGsStore((s) => s.epgs);
  const fetchEPGs = useEPGsStore((s) => s.fetchEPGs);
  const channelGroups = useChannelsStore((s) => s.channelGroups);

  const [sourceId, setSourceId] = useState(null);
  const [referenceSourceId, setReferenceSourceId] = useState(null);
  const [scope, setScope] = useState(
    selectedChannelIds.length > 0 ? 'selected' : 'groups'
  );
  const [selectedGroupIds, setSelectedGroupIds] = useState([]);
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const [refreshAfter, setRefreshAfter] = useState(true);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applyLoading, setApplyLoading] = useState(false);
  const [preview, setPreview] = useState(null);
  const prevOpenedRef = useRef(false);

  const sourceOptions = useMemo(() => {
    return Object.values(epgs || {})
      .filter((s) => s && s.is_active !== false && s.source_type !== 'dummy')
      .map((s) => ({
        value: String(s.id),
        label: `${s.name} (${s.epg_data_count ?? 0} EPG entries)`,
      }));
  }, [epgs]);

  const groupOptions = useMemo(() => {
    return Object.values(channelGroups || {})
      .filter((g) => g && g.hasChannels !== false)
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
      .map((g) => ({
        value: String(g.id),
        label: g.name,
      }));
  }, [channelGroups]);

  const frGroupIds = useMemo(() => {
    return groupOptions
      .filter((g) =>
        /^(FRANCE|SPORT FR|DAZN FRANCE)/i.test(g.label.trim())
      )
      .map((g) => g.value);
  }, [groupOptions]);

  useEffect(() => {
    if (opened && !prevOpenedRef.current) {
      setPreview(null);
      setScope(selectedChannelIds.length > 0 ? 'selected' : 'groups');
      if (Object.keys(epgs || {}).length === 0) {
        fetchEPGs?.();
      }
    }
    prevOpenedRef.current = opened;
  }, [opened, selectedChannelIds.length, epgs, fetchEPGs]);

  useEffect(() => {
    if (opened && !sourceId && sourceOptions.length > 0) {
      const preferred =
        sourceOptions.find((o) => /xmltvfr/i.test(o.label)) || sourceOptions[0];
      setSourceId(preferred.value);
    }
  }, [opened, sourceId, sourceOptions]);

  const referenceOptions = useMemo(() => {
    return sourceOptions.filter((o) => o.value !== sourceId);
  }, [sourceOptions, sourceId]);

  useEffect(() => {
    if (opened && sourceId && !referenceSourceId && referenceOptions.length > 0) {
      const preferredRef =
        referenceOptions.find((o) => /atlas/i.test(o.label)) || null;
      if (preferredRef) {
        setReferenceSourceId(preferredRef.value);
      }
    }
  }, [opened, sourceId, referenceSourceId, referenceOptions]);

  const buildPayload = (dryRun) => {
    const payload = {
      epg_source_id: Number(sourceId),
      only_unmapped: onlyUnmapped,
      dry_run: dryRun,
      refresh_after: !dryRun && refreshAfter,
    };
    if (referenceSourceId && referenceSourceId !== sourceId) {
      payload.reference_epg_source_id = Number(referenceSourceId);
    }
    if (scope === 'selected' && selectedChannelIds.length > 0) {
      payload.channel_ids = selectedChannelIds.map((id) => Number(id));
    } else if (scope === 'groups' && selectedGroupIds.length > 0) {
      payload.group_ids = selectedGroupIds.map((id) => Number(id));
    }
    return payload;
  };

  const handlePreview = async () => {
    if (!sourceId) return;
    setPreviewLoading(true);
    try {
      const res = await API.matchEpgBySource(buildPayload(true));
      setPreview(res);
    } catch {
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApply = async () => {
    if (!sourceId) return;
    setApplyLoading(true);
    try {
      const res = await API.matchEpgBySource(buildPayload(false));
      showNotification({
        title: 'EPG Match completed',
        message: `${res.matched} matched (${res.updated} updated, ${res.skipped} skipped) on ${res.epg_source_name}${res.refresh_started ? ' — EPG refresh started.' : '.'}`,
      });
      await onMatched?.(res);
      onClose();
    } catch {
      // notification handled by API.matchEpgBySource
    } finally {
      setApplyLoading(false);
    }
  };

  const busy = previewLoading || applyLoading;
  const noGroupWarning =
    scope === 'groups' && selectedGroupIds.length === 0;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="lg"
      zIndex={9999}
      overlayProps={overlayProps}
      title={
        <Group gap="xs">
          <Wand2 size={18} color="#3BA882" />
          <Text fw={600} size="lg">
            Match EPG by Source
          </Text>
        </Group>
      }
    >
      <Stack gap="sm">
        <Select
          label="Target EPG Source"
          placeholder="Select an EPG source..."
          data={sourceOptions}
          value={sourceId}
          onChange={(val) => {
            setSourceId(val);
            if (val === referenceSourceId) {
              setReferenceSourceId(null);
            }
            setPreview(null);
          }}
          comboboxProps={{ zIndex: 10000 }}
          searchable
          required
        />

        {referenceOptions.length > 0 && (
          <Select
            label="Verify Against Reference Schedule (optional)"
            description="Compares today & tomorrow programs (0h / ±1h) against the reference EPG before switching."
            placeholder="None (match by channel name / tvg_id only)"
            data={referenceOptions}
            value={referenceSourceId}
            onChange={(val) => {
              setReferenceSourceId(val);
              setPreview(null);
            }}
            comboboxProps={{ zIndex: 10000 }}
            clearable
          />
        )}

        {selectedChannelIds.length > 0 && (
          <Radio.Group
            label="Target Channels"
            value={scope}
            onChange={(val) => {
              setScope(val);
              setPreview(null);
            }}
          >
            <Group mt={4} gap="md">
              <Radio
                value="selected"
                label={`Selected channels (${selectedChannelIds.length})`}
              />
              <Radio value="groups" label="By channel groups" />
            </Group>
          </Radio.Group>
        )}

        {scope === 'groups' && (
          <Stack gap={6}>
            <MultiSelect
              label="Channel Groups (leave empty for all channels)"
              placeholder="Choose one or more groups..."
              data={groupOptions}
              value={selectedGroupIds}
              onChange={(vals) => {
                setSelectedGroupIds(vals);
                setPreview(null);
              }}
              comboboxProps={{ zIndex: 10000 }}
              searchable
              clearable
              maxDropdownHeight={220}
            />
            {frGroupIds.length > 0 && (
              <Group gap="xs">
                <Button
                  size="xs"
                  variant="light"
                  color="teal"
                  onClick={() => {
                    setSelectedGroupIds(frGroupIds);
                    setPreview(null);
                  }}
                >
                  Select FR &amp; Sport FR groups ({frGroupIds.length})
                </Button>
                {selectedGroupIds.length > 0 && (
                  <Button
                    size="xs"
                    variant="subtle"
                    color="gray"
                    onClick={() => {
                      setSelectedGroupIds([]);
                      setPreview(null);
                    }}
                  >
                    Clear groups
                  </Button>
                )}
              </Group>
            )}
          </Stack>
        )}

        {noGroupWarning && (
          <Alert color="yellow" variant="light" py="xs">
            <Text size="xs">
              No group selected: matching will run across all channels in your
              lineup.
            </Text>
          </Alert>
        )}

        <Group gap="lg" wrap="wrap">
          <Checkbox
            size="xs"
            label="Only match channels without EPG"
            checked={onlyUnmapped}
            onChange={(e) => {
              setOnlyUnmapped(e.currentTarget.checked);
              setPreview(null);
            }}
          />
          <Checkbox
            size="xs"
            label="Refresh EPG programs immediately after matching"
            checked={refreshAfter}
            onChange={(e) => setRefreshAfter(e.currentTarget.checked)}
          />
        </Group>

        {preview && (
          <>
            <Divider />
            <Stack gap="xs">
              <Group justify="space-between" wrap="wrap">
                <Group gap="xs">
                  <Badge color="teal" variant="light">
                    {`${preview.matched} matched`}
                  </Badge>
                  <Badge color="blue" variant="light">
                    {`${preview.updated} to update`}
                  </Badge>
                  <Badge color="gray" variant="light">
                    {`${preview.skipped} skipped`}
                  </Badge>
                </Group>
                <Text size="xs" c="dimmed">
                  Schedule: {preview.by_method?.schedule ?? 0} • Name:{' '}
                  {preview.by_method?.clean_name ?? 0} • tvg_id:{' '}
                  {preview.by_method?.tvg_id ?? 0} • Fuzzy:{' '}
                  {preview.by_method?.fuzzy ?? 0}
                  {preview.shifted ? ` • ±1h: ${preview.shifted}` : ''}
                </Text>
              </Group>

              {preview.sample_matches?.length > 0 && (
                <ScrollArea h={180} offsetScrollbars>
                  <Stack gap={4}>
                    {preview.sample_matches.map((m) => (
                      <Flex
                        key={m.channel_id}
                        justify="space-between"
                        align="center"
                        gap="xs"
                        px="xs"
                        py={4}
                        style={{
                          borderRadius: 6,
                          backgroundColor: 'rgba(255,255,255,0.04)',
                        }}
                      >
                        <Text size="xs" truncate style={{ flex: 1 }}>
                          {m.channel_number ? `#${m.channel_number} ` : ''}
                          {m.channel_name}
                        </Text>
                        <Text size="xs" c="teal.3" truncate style={{ flex: 1 }}>
                          → {m.epg_name} ({m.epg_tvg_id})
                        </Text>
                        <Group gap={4} wrap="nowrap">
                          {m.offset_seconds ? (
                            <Badge size="xs" variant="light" color="orange">
                              {m.offset_seconds > 0 ? '+1h' : '-1h'}
                            </Badge>
                          ) : null}
                          <Badge size="xs" variant="outline" color="gray">
                            {m.method}
                          </Badge>
                        </Group>
                      </Flex>
                    ))}
                  </Stack>
                </ScrollArea>
              )}
            </Stack>
          </>
        )}

        <Divider />

        <Group justify="space-between" mt={4}>
          <Button
            variant="light"
            color="gray"
            leftSection={<Eye size={14} />}
            loading={previewLoading}
            disabled={!sourceId || busy}
            onClick={handlePreview}
          >
            Preview
          </Button>
          <Group gap="xs">
            <Button variant="default" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              color="teal"
              leftSection={<Wand2 size={14} />}
              loading={applyLoading}
              disabled={!sourceId || busy}
              onClick={handleApply}
            >
              Match EPG
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
};

export default EpgMatchBySourceModal;
