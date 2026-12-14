import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Stack,
  Switch,
  Text,
} from '@mantine/core';
import { AlertTriangle, Info, Scissors } from 'lucide-react';
import { processRecording } from '../../utils/cards/RecordingCardUtils.js';
import { showNotification } from '../../utils/notificationUtils.js';

const SPLIT_MODE_OPTIONS = [
  { label: 'Quarters (Q1–Q4)', value: 'quarters' },
  { label: 'Halves', value: 'halves' },
  { label: 'By Duration', value: 'duration' },
  { label: 'Equal Parts', value: 'parts' },
  { label: 'No-Ads Only', value: 'none' },
];

const DURATION_PRESETS = [15, 30, 45, 60];

const SPLIT_MODE_DESCRIPTIONS = {
  quarters:
    'Automatically detects commercial breaks and halftime to split into Q1, Q2, Q3, and Q4.',
  halves:
    'Automatically detects the halftime break to split into 1st Half and 2nd Half.',
  duration: 'Splits the recording into fixed-length parts.',
  parts: 'Splits the recording into N equal-duration parts.',
  none: 'Creates a single commercial-free copy without splitting into parts.',
};

const RecordingSplitModal = ({ opened, onClose, recording }) => {
  const [splitMode, setSplitMode] = useState('quarters');
  const [removeAds, setRemoveAds] = useState(true);
  const [keepNoAdsFull, setKeepNoAdsFull] = useState(false);
  const [partMinutes, setPartMinutes] = useState(30);
  const [partCount, setPartCount] = useState(4);
  const [deleteOriginal, setDeleteOriginal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (opened) {
      setSplitMode('quarters');
      setRemoveAds(true);
      setKeepNoAdsFull(false);
      setPartMinutes(30);
      setPartCount(4);
      setDeleteOriginal(false);
    }
  }, [opened, recording?.id]);

  const effectiveRemoveAds = splitMode === 'none' ? true : removeAds;

  const handleSubmit = async () => {
    if (!recording?.id) return;
    setSubmitting(true);
    try {
      await processRecording(recording, {
        split_mode: splitMode,
        remove_ads: effectiveRemoveAds,
        keep_no_ads_full: splitMode === 'none' ? true : Boolean(effectiveRemoveAds && keepNoAdsFull),
        part_minutes: Number(partMinutes) || 30,
        part_count: Number(partCount) || 4,
        delete_original: Boolean(deleteOriginal),
      });
      showNotification({
        title: 'Processing started',
        message: deleteOriginal
          ? 'Queued video processing (original will be deleted at 100%)'
          : 'Queued video processing (original recording will be kept)',
        color: 'indigo',
        autoClose: 2500,
      });
      onClose?.();
    } catch (error) {
      console.error('Failed to start recording split/process', error);
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    recording?.custom_properties?.program?.title || 'Custom Recording';

  if (!opened) return null;

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <Modal
        opened={opened}
        onClose={onClose}
        title={
          <Group gap={8}>
            <Scissors size={18} />
            <Text fw={600}>Split & Process Video</Text>
          </Group>
        }
        centered
        size="md"
        zIndex={9999}
        styles={{
          content: { backgroundColor: '#18181B', color: 'white' },
          header: { backgroundColor: '#18181B', color: 'white' },
          title: { color: 'white' },
        }}
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed" lineClamp={1}>
            {title}
          </Text>

          <Alert
            color={deleteOriginal ? 'orange' : 'teal'}
            variant="light"
            icon={deleteOriginal ? <AlertTriangle size={16} /> : <Info size={16} />}
            title={deleteOriginal ? 'Original will be deleted' : 'Original preserved'}
          >
            {deleteOriginal
              ? 'The original full-length recording will be permanently deleted once all clips reach 100% and are verified.'
              : 'The original full-length recording is kept intact. New clips will be added alongside it.'}
          </Alert>

          <Stack gap={6}>
            <Text size="sm" fw={600}>
              Split mode
            </Text>
            <SegmentedControl
              fullWidth
              value={splitMode}
              onChange={setSplitMode}
              data={SPLIT_MODE_OPTIONS}
              size="xs"
            />
            <Text size="xs" c="dimmed">
              {SPLIT_MODE_DESCRIPTIONS[splitMode]}
            </Text>
          </Stack>

          {splitMode === 'duration' && (
            <Stack gap={6}>
              <Text size="sm" fw={500}>
                Segment length (minutes)
              </Text>
              <Group gap="xs">
                {DURATION_PRESETS.map((mins) => (
                  <Button
                    key={mins}
                    size="xs"
                    variant={Number(partMinutes) === mins ? 'filled' : 'default'}
                    onClick={() => setPartMinutes(mins)}
                  >
                    {mins} min
                  </Button>
                ))}
              </Group>
              <NumberInput
                value={partMinutes}
                onChange={(val) => setPartMinutes(val)}
                min={1}
                max={600}
                step={5}
                size="xs"
                label="Custom duration (minutes)"
              />
            </Stack>
          )}

          {splitMode === 'parts' && (
            <NumberInput
              label="Number of equal parts"
              value={partCount}
              onChange={(val) => setPartCount(val)}
              min={2}
              max={20}
              step={1}
              size="sm"
            />
          )}

          <Stack gap={8}>
            <Switch
              label="Remove commercials (Comskip)"
              description={
                splitMode === 'quarters' || splitMode === 'halves'
                  ? 'Also detects commercial & halftime breaks cleanly before splitting'
                  : 'Removes detected commercial breaks from output clips'
              }
              checked={effectiveRemoveAds}
              disabled={splitMode === 'none'}
              onChange={(e) => setRemoveAds(e.currentTarget.checked)}
            />

            {effectiveRemoveAds && splitMode !== 'none' && (
              <Switch
                label="Also keep a full-length No-Ads copy"
                description="Creates an extra commercial-free full video in addition to the split parts"
                checked={keepNoAdsFull}
                onChange={(e) => setKeepNoAdsFull(e.currentTarget.checked)}
              />
            )}

            <Switch
              label="Delete original file after 100% completion"
              description="Permanently removes the full-length source file once all clips are verified"
              color="red"
              checked={deleteOriginal}
              onChange={(e) => setDeleteOriginal(e.currentTarget.checked)}
            />
          </Stack>

          <Group justify="flex-end" pt="xs">
            <Button variant="default" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              color="indigo"
              leftSection={<Scissors size={14} />}
              loading={submitting}
              onClick={handleSubmit}
            >
              Start Processing
            </Button>
          </Group>
        </Stack>
      </Modal>
    </div>
  );
};

export default RecordingSplitModal;
