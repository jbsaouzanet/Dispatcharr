import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Divider,
  Group,
  Loader,
  Modal,
  MultiSelect,
  NumberInput,
  Radio,
  RadioGroup,
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';
import { FolderSync, Info } from 'lucide-react';
import {
  autoImportChannels,
  getChannelNumberValue,
  getChannelProfileIds,
  getStreamFilterOptions,
  previewAutoImportChannels,
} from '../../utils/tables/StreamsTableUtils.js';
import { showNotification } from '../../utils/notificationUtils.js';

const EMPTY_ARRAY = Object.freeze([]);

const AutoImportChannelsModal = ({
  opened,
  onClose,
  m3uOptions = EMPTY_ARRAY,
  groupOptions = EMPTY_ARRAY,
  channelProfiles = EMPTY_ARRAY,
  selectedProfileId = '0',
  initialM3uIds = EMPTY_ARRAY,
  initialGroupNames = EMPTY_ARRAY,
  onStarted,
}) => {
  const [selectedM3uIds, setSelectedM3uIds] = useState([]);
  const [selectedGroups, setSelectedGroups] = useState([]);
  const [availableGroups, setAvailableGroups] = useState([]);
  const [selectedProfileIds, setSelectedProfileIds] = useState(['all']);
  const [mode, setMode] = useState('provider');
  const [customStartNumber, setCustomStartNumber] = useState(1);
  const [onlyUnassigned, setOnlyUnassigned] = useState(true);
  const [hideStale, setHideStale] = useState(true);
  const [skipDuplicateNames, setSkipDuplicateNames] = useState(true);
  const [enableAutoSync, setEnableAutoSync] = useState(false);

  const [preview, setPreview] = useState({
    stream_count: 0,
    group_count: 0,
    groups: [],
  });
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const wasOpenedRef = useRef(false);

  useEffect(() => {
    if (!opened) {
      wasOpenedRef.current = false;
      return;
    }
    if (wasOpenedRef.current) return;
    wasOpenedRef.current = true;
    setSelectedM3uIds(initialM3uIds.map(String));
    setSelectedGroups(initialGroupNames.map(String));
    setAvailableGroups(groupOptions);
    setSelectedProfileIds(
      selectedProfileId === '0' ? ['all'] : [String(selectedProfileId)]
    );
  }, [opened, initialM3uIds, initialGroupNames, groupOptions, selectedProfileId]);

  // Refresh group options when selected M3U sources change inside the modal
  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams();
        if (selectedM3uIds.length > 0) {
          params.append('m3u_account', selectedM3uIds.join(','));
        }
        const options = await getStreamFilterOptions(params);
        if (!cancelled && options && Array.isArray(options.groups)) {
          const nextGroups = options.groups
            .filter((g) => g != null && g !== '')
            .map((g) => String(g));
          setAvailableGroups(nextGroups);
          setSelectedGroups((prev) =>
            prev.filter((g) => nextGroups.includes(g))
          );
        }
      } catch {
        // Keep existing group options on transient error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [opened, selectedM3uIds]);

  // Fetch live import preview count whenever filters change
  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setLoadingPreview(true);
    const timer = setTimeout(async () => {
      try {
        const result = await previewAutoImportChannels({
          m3u_account_ids: selectedM3uIds.map((id) => Number(id)),
          group_names: selectedGroups,
          only_unassigned: onlyUnassigned,
          hide_stale: hideStale,
          skip_duplicate_names: skipDuplicateNames,
        });
        if (!cancelled && result) {
          setPreview(result);
        }
      } catch {
        if (!cancelled) {
          setPreview({ stream_count: 0, group_count: 0, groups: [] });
        }
      } finally {
        if (!cancelled) {
          setLoadingPreview(false);
        }
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    opened,
    selectedM3uIds,
    selectedGroups,
    onlyUnassigned,
    hideStale,
    skipDuplicateNames,
  ]);

  const profileOptions = useMemo(
    () => [
      {
        group: 'Special',
        items: [
          { value: 'all', label: 'All Profiles' },
          { value: 'none', label: 'No Profiles' },
        ],
      },
      {
        group: 'Profiles',
        items: channelProfiles
          .filter((profile) => profile.id.toString() !== '0')
          .map((profile) => ({
            value: profile.id.toString(),
            label: profile.name,
          })),
      },
    ],
    [channelProfiles]
  );

  const handleProfileChange = (newValue) => {
    const lastSelected = newValue[newValue.length - 1];
    if (lastSelected === 'all' || lastSelected === 'none') {
      setSelectedProfileIds([lastSelected]);
    } else if (newValue.includes('all') || newValue.includes('none')) {
      setSelectedProfileIds(
        newValue.filter((v) => v !== 'all' && v !== 'none')
      );
    } else {
      setSelectedProfileIds(newValue);
    }
  };

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const channelProfileIds = getChannelProfileIds(
        selectedProfileIds,
        selectedProfileId
      );
      const startingChannelNumber = getChannelNumberValue(
        mode,
        customStartNumber
      );

      const response = await autoImportChannels({
        m3u_account_ids: selectedM3uIds.map((id) => Number(id)),
        group_names: selectedGroups,
        channel_profile_ids: channelProfileIds,
        starting_channel_number: startingChannelNumber,
        only_unassigned: onlyUnassigned,
        hide_stale: hideStale,
        skip_duplicate_names: skipDuplicateNames,
        enable_auto_sync: enableAutoSync,
      });

      if (response?.status === 'no_streams') {
        showNotification({
          title: 'Auto-Import Channels',
          message: enableAutoSync
            ? 'No new channels to import; Auto Channel Sync enabled on matching groups.'
            : 'No matching streams found to import.',
          color: 'blue',
        });
      }

      if (onStarted) {
        onStarted(response);
      }
      onClose();
    } catch {
      // Error notification handled by API layer
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={
        <Group gap="xs">
          <FolderSync size={18} />
          <Text fw={600}>Auto-Import Channels by Category</Text>
        </Group>
      }
      size="lg"
      centered
    >
      <Stack gap="sm">
        <Alert icon={<Info size={16} />} color="blue" variant="light">
          <Text size="xs">
            Automatically creates channels from your M3U streams using each
            stream&apos;s default provider category (Group) without manually
            selecting thousands of rows.
          </Text>
        </Alert>

        <MultiSelect
          label="M3U Sources"
          description="Leave empty to include all active M3U accounts"
          placeholder="All active M3U sources"
          data={m3uOptions}
          value={selectedM3uIds}
          onChange={setSelectedM3uIds}
          searchable
          clearable
        />

        <MultiSelect
          label="Provider Categories (Groups)"
          description="Leave empty to import all provider categories with their default category name"
          placeholder="All provider categories"
          data={availableGroups}
          value={selectedGroups}
          onChange={setSelectedGroups}
          searchable
          clearable
        />

        <Stack gap={6}>
          <Checkbox
            checked={onlyUnassigned}
            onChange={(e) => setOnlyUnassigned(e.currentTarget.checked)}
            label="Skip streams already assigned to a channel"
          />
          <Checkbox
            checked={skipDuplicateNames}
            onChange={(e) => setSkipDuplicateNames(e.currentTarget.checked)}
            label="Skip duplicate channel names within the same category"
          />
          <Checkbox
            checked={hideStale}
            onChange={(e) => setHideStale(e.currentTarget.checked)}
            label="Skip stale streams"
          />
          <Checkbox
            checked={enableAutoSync}
            onChange={(e) => setEnableAutoSync(e.currentTarget.checked)}
            label="Also enable Auto Channel Sync on matching provider categories"
          />
        </Stack>

        <Divider label="Channel Profiles & Numbering" labelPosition="left" />

        <MultiSelect
          label="Channel Profiles"
          placeholder="Select profiles..."
          data={profileOptions}
          value={selectedProfileIds}
          onChange={handleProfileChange}
          searchable
          clearable
        />

        <RadioGroup
          value={mode}
          onChange={setMode}
          label="Numbering Mode"
        >
          <Stack mt="xs" gap={6}>
            <Radio
              value="provider"
              label="Use Provider Numbers"
              description="Use tvg-chno / channel-number from stream metadata, auto-assign for conflicts"
            />
            <Radio
              value="auto"
              label="Auto-Assign Sequential"
              description="Start from the lowest available channel number"
            />
            <Radio
              value="highest"
              label="Auto-Assign After Highest"
              description="Start sequentially after the current highest channel"
            />
            <Radio
              value="custom"
              label="Start from Custom Number"
            />
          </Stack>
        </RadioGroup>

        {mode === 'custom' && (
          <NumberInput
            label="Starting Channel Number"
            value={customStartNumber}
            onChange={setCustomStartNumber}
            min={1}
          />
        )}

        <Divider />

        <Stack
          gap={6}
          p="xs"
          style={{
            border: '1px solid #3f3f46',
            borderRadius: 6,
            backgroundColor: '#1f1f23',
          }}
        >
          <Group justify="space-between" align="center">
            <Text size="xs" fw={600}>
              Import Preview
            </Text>
            {loadingPreview ? (
              <Group gap={6}>
                <Loader size="xs" />
                <Text size="xs" c="dimmed">
                  Calculating...
                </Text>
              </Group>
            ) : (
              <Text size="xs" c={preview.stream_count > 0 ? 'green' : 'dimmed'}>
                {preview.stream_count} stream(s) across {preview.group_count}{' '}
                category(ies)
              </Text>
            )}
          </Group>

          {!loadingPreview && preview.groups?.length > 0 && (
            <ScrollArea.Autosize mah={88}>
              <Group gap={4}>
                {preview.groups.slice(0, 40).map((g) => (
                  <Badge key={g.name} size="xs" variant="light" color="gray">
                    {g.name}: {g.count}
                  </Badge>
                ))}
                {preview.groups.length > 40 && (
                  <Badge size="xs" variant="outline" color="gray">
                    +{preview.groups.length - 40} more
                  </Badge>
                )}
              </Group>
            </ScrollArea.Autosize>
          )}
        </Stack>

        <Group justify="flex-end" mt="xs">
          <Button variant="default" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            loading={submitting}
            disabled={
              loadingPreview ||
              (preview.stream_count === 0 && !enableAutoSync)
            }
          >
            {preview.stream_count > 0
              ? `Auto-Import ${preview.stream_count} Channel${preview.stream_count === 1 ? '' : 's'}`
              : 'Apply Auto-Sync'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};

export default AutoImportChannelsModal;
