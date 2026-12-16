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
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';
import { Stethoscope } from 'lucide-react';
import API from '../../api.js';
import { showNotification } from '../../utils/notificationUtils.js';

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
};

const DvrDoctorModal = ({ opened, onClose, onCompleted }) => {
  const [cleanupMissingDb, setCleanupMissingDb] = useState(false);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await API.previewDvrDoctor({
          cleanup_missing_db: cleanupMissingDb,
        });
        if (!cancelled) {
          setPreview(res);
        }
      } catch {
        if (!cancelled) {
          setPreview(null);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [opened, cleanupMissingDb]);

  const restoredCount = preview?.restored_count || 0;
  const repairedCount = preview?.repaired_count || 0;
  const brokenCount = preview?.broken_db_count || 0;
  const hasActions =
    restoredCount > 0 ||
    repairedCount > 0 ||
    (cleanupMissingDb && brokenCount > 0);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await API.runDvrDoctor({
        cleanup_missing_db: cleanupMissingDb,
      });
      const parts = [];
      if (res?.restored_count > 0) {
        parts.push(`${res.restored_count} restored`);
      }
      if (res?.repaired_count > 0) {
        parts.push(`${res.repaired_count} repaired`);
      }
      if (res?.removed_broken_count > 0) {
        parts.push(`${res.removed_broken_count} broken removed`);
      }
      showNotification({
        title: 'DVR Doctor Complete',
        message:
          parts.length > 0
            ? `Completed: ${parts.join(', ')}.`
            : 'Everything looks healthy — no issues to repair.',
        color: parts.length > 0 ? 'green' : 'blue',
      });
      if (onCompleted) {
        await onCompleted(res);
      }
      onClose();
    } catch {
      // Error notification handled by API layer
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={
        <Group gap="xs">
          <Stethoscope size={18} />
          <Text fw={600}>DVR Doctor</Text>
        </Group>
      }
      size="lg"
      centered
    >
      <Stack gap="sm">
        <Alert icon={<Stethoscope size={16} />} color="blue" variant="light">
          <Text size="xs">
            Scans your recording folders (local &amp; Koofr) to restore lost
            &quot;Previously Recorded&quot; entries, re-link split clips (Q1–Q4 /
            Halves / No Ads), and clear stuck processing jobs.
          </Text>
        </Alert>

        {loading ? (
          <Group justify="center" py="md">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              Scanning recording directories...
            </Text>
          </Group>
        ) : (
          <Stack gap="xs">
            <Group gap="xs">
              <Badge color={restoredCount > 0 ? 'green' : 'gray'} variant="light">
                {restoredCount} orphaned recording(s) to restore
              </Badge>
              <Badge color={repairedCount > 0 ? 'blue' : 'gray'} variant="light">
                {repairedCount} entry(ies) to repair
              </Badge>
              <Badge color={brokenCount > 0 ? 'orange' : 'gray'} variant="light">
                {brokenCount} DB entry(ies) missing files
              </Badge>
            </Group>

            {preview?.restored_items?.length > 0 && (
              <>
                <Divider label="Recordings Found on Disk" labelPosition="left" />
                <ScrollArea.Autosize mah={180}>
                  <Stack gap={6}>
                    {preview.restored_items.map((item) => (
                      <Group
                        key={`${item.file_name}-${item.start_time}`}
                        justify="space-between"
                        wrap="nowrap"
                        p={6}
                        style={{
                          border: '1px solid #3f3f46',
                          borderRadius: 6,
                          backgroundColor: '#1f1f23',
                        }}
                      >
                        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
                          <Text size="xs" fw={600} truncate>
                            {item.title}
                          </Text>
                          <Text size="xs" c="dimmed" truncate>
                            {item.file_name}
                          </Text>
                        </Stack>
                        <Group gap={6} wrap="nowrap">
                          {item.clips_count > 0 && (
                            <Badge size="xs" color="blue" variant="light">
                              +{item.clips_count} clip{item.clips_count === 1 ? '' : 's'}
                            </Badge>
                          )}
                          <Badge size="xs" color="gray" variant="light">
                            {formatBytes(item.size_bytes)}
                          </Badge>
                        </Group>
                      </Group>
                    ))}
                  </Stack>
                </ScrollArea.Autosize>
              </>
            )}

            {preview?.repaired_items?.length > 0 && (
              <>
                <Divider label="Repairs Detected" labelPosition="left" />
                <ScrollArea.Autosize mah={110}>
                  <Stack gap={4}>
                    {preview.repaired_items.map((item) => (
                      <Group key={item.id} justify="space-between" wrap="nowrap">
                        <Text size="xs" truncate>
                          {item.title}
                        </Text>
                        <Badge size="xs" color="blue" variant="light">
                          {item.repairs.join(', ')}
                        </Badge>
                      </Group>
                    ))}
                  </Stack>
                </ScrollArea.Autosize>
              </>
            )}

            {brokenCount > 0 && (
              <Checkbox
                checked={cleanupMissingDb}
                onChange={(e) => setCleanupMissingDb(e.currentTarget.checked)}
                label={`Also remove ${brokenCount} broken DB entry(ies) whose files no longer exist on disk`}
              />
            )}

            {!hasActions && (
              <Text size="xs" c="dimmed">
                No missing recordings or broken entries detected.
              </Text>
            )}
          </Stack>
        )}

        <Group justify="flex-end" mt="xs">
          <Button variant="default" onClick={onClose} disabled={running}>
            Cancel
          </Button>
          <Button
            color="blue"
            onClick={handleRun}
            loading={running}
            disabled={loading || !hasActions}
          >
            {restoredCount > 0
              ? `Restore ${restoredCount} Recording${restoredCount === 1 ? '' : 's'}`
              : 'Repair DVR'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};

export default DvrDoctorModal;
