import React, { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Divider,
  Group,
  Loader,
  Modal,
  Radio,
  RadioGroup,
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';
import { AlertTriangle, Sparkles } from 'lucide-react';
import {
  cleanupDuplicateChannels,
  previewCleanupDuplicateChannels,
} from '../../utils/tables/ChannelsTableUtils.js';
import { showNotification } from '../../utils/notificationUtils.js';

const CleanupDuplicateChannelsModal = ({ opened, onClose, onCleaned }) => {
  const [matchMode, setMatchMode] = useState('name_group');
  const [mergeStreams, setMergeStreams] = useState(true);
  const [preview, setPreview] = useState({
    duplicate_groups: 0,
    channels_to_keep: 0,
    channels_to_delete: 0,
    sample_groups: [],
  });
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setLoadingPreview(true);
    (async () => {
      try {
        const res = await previewCleanupDuplicateChannels({
          match_mode: matchMode,
          merge_streams: mergeStreams,
        });
        if (!cancelled && res) {
          setPreview(res);
        }
      } catch {
        if (!cancelled) {
          setPreview({
            duplicate_groups: 0,
            channels_to_keep: 0,
            channels_to_delete: 0,
            sample_groups: [],
          });
        }
      } finally {
        if (!cancelled) {
          setLoadingPreview(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [opened, matchMode, mergeStreams]);

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const res = await cleanupDuplicateChannels({
        match_mode: matchMode,
        merge_streams: mergeStreams,
      });

      const deleted = res?.deleted_count || 0;
      const kept = res?.kept_groups || 0;
      showNotification({
        title: 'Channels Cleaned Up',
        message:
          deleted > 0
            ? `Removed ${deleted} duplicate channel${deleted === 1 ? '' : 's'} (kept ${kept} unique channel${kept === 1 ? '' : 's'}).`
            : 'No duplicate channels found.',
        color: deleted > 0 ? 'green' : 'blue',
      });

      if (onCleaned) {
        await onCleaned(res);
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
          <Sparkles size={18} />
          <Text fw={600}>Clean Up Duplicate Channels</Text>
        </Group>
      }
      size="md"
      centered
    >
      <Stack gap="sm">
        <Alert icon={<AlertTriangle size={16} />} color="yellow" variant="light">
          <Text size="xs">
            Removes duplicate channels and keeps only one channel per group.
            Existing DVR recordings and rules are automatically preserved on the
            kept channel.
          </Text>
        </Alert>

        <RadioGroup
          value={matchMode}
          onChange={setMatchMode}
          label="Duplicate Detection Mode"
        >
          <Stack mt="xs" gap={6}>
            <Radio
              value="name_group"
              label="Same Name & Category"
              description="Matches channels with the same name inside the same category (recommended)"
            />
            <Radio
              value="name"
              label="Same Name (Any Category)"
              description="Matches channels with the same name across all categories"
            />
            <Radio
              value="stream"
              label="Identical Streams"
              description="Matches channels linked to the exact same stream(s)"
            />
          </Stack>
        </RadioGroup>

        <Checkbox
          checked={mergeStreams}
          onChange={(e) => setMergeStreams(e.currentTarget.checked)}
          label="Merge unique streams from deleted duplicates into the kept channel"
        />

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
              Cleanup Preview
            </Text>
            {loadingPreview ? (
              <Group gap={6}>
                <Loader size="xs" />
                <Text size="xs" c="dimmed">
                  Scanning channels...
                </Text>
              </Group>
            ) : (
              <Text
                size="xs"
                c={preview.channels_to_delete > 0 ? 'orange' : 'green'}
              >
                {preview.channels_to_delete > 0
                  ? `${preview.channels_to_delete} duplicate(s) to remove (${preview.channels_to_keep} kept)`
                  : 'No duplicates found'}
              </Text>
            )}
          </Group>

          {!loadingPreview && preview.sample_groups?.length > 0 && (
            <ScrollArea.Autosize mah={140}>
              <Stack gap={4}>
                {preview.sample_groups.map((item) => (
                  <Group
                    key={item.keep_id}
                    justify="space-between"
                    wrap="nowrap"
                    gap="xs"
                  >
                    <Text size="xs" truncate style={{ flex: 1 }}>
                      {item.name}{' '}
                      <Text span c="dimmed" size="xs">
                        ({item.group_name})
                      </Text>
                    </Text>
                    <Badge size="xs" color="red" variant="light">
                      -{item.remove_count}
                    </Badge>
                  </Group>
                ))}
              </Stack>
            </ScrollArea.Autosize>
          )}
        </Stack>

        <Group justify="flex-end" mt="xs">
          <Button variant="default" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            color="red"
            onClick={handleConfirm}
            loading={submitting}
            disabled={loadingPreview || preview.channels_to_delete === 0}
          >
            {preview.channels_to_delete > 0
              ? `Clean Up ${preview.channels_to_delete} Duplicate${preview.channels_to_delete === 1 ? '' : 's'}`
              : 'Clean Up Channels'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};

export default CleanupDuplicateChannelsModal;
