import React from 'react';
import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import dayjs from 'dayjs';
import { AlertTriangle } from 'lucide-react';
import useVideoStore from '../store/useVideoStore';

export default function PlaybackConflictModal() {
  const pendingPlayback = useVideoStore((s) => s.pendingPlayback);
  const confirmPendingPlayback = useVideoStore(
    (s) => s.confirmPendingPlayback
  );
  const cancelPendingPlayback = useVideoStore((s) => s.cancelPendingPlayback);

  if (!pendingPlayback) {
    return null;
  }

  const { conflict, metadata } = pendingPlayback;
  const active = conflict?.active_recording;
  const upcoming = conflict?.upcoming_recording;
  const targetRec = active || upcoming;
  const isActive = Boolean(active);
  const minsUntil =
    upcoming?.starts_in_seconds != null
      ? Math.max(1, Math.ceil(upcoming.starts_in_seconds / 60))
      : null;

  return (
    <Modal
      opened={true}
      onClose={cancelPendingPlayback}
      title={
        isActive
          ? 'Enregistrement TV en cours (1 session max)'
          : 'Enregistrement TV imminent (1 session max)'
      }
      centered
      zIndex={10000}
      styles={{
        content: { backgroundColor: '#18181B', color: '#ffffff' },
        header: { backgroundColor: '#18181B', color: '#ffffff' },
        title: { color: '#ffffff', fontWeight: 600 },
      }}
    >
      <Stack gap="md">
        <Alert
          color={isActive ? 'red' : 'orange'}
          variant="light"
          icon={<AlertTriangle size={16} />}
          title={
            targetRec
              ? `${targetRec.title} (${targetRec.channel_name})`
              : 'Conflit de session'
          }
        >
          <Text size="xs">
            {isActive
              ? `Un enregistrement est actuellement en cours jusqu'à ${dayjs(active.end_time).format('HH:mm')}. Ce compte n'a qu'une session simultanée : la lecture risque d'échouer ou de ne pas démarrer.`
              : `Un enregistrement est programmé dans ${minsUntil ?? 'quelques'} min (${dayjs(upcoming.start_time).format('HH:mm')}–${dayjs(upcoming.end_time).format('HH:mm')}). La lecture sera automatiquement coupée au démarrage de l'enregistrement pour le protéger.`}
          </Text>
        </Alert>

        {metadata?.name && (
          <Text size="xs" c="dimmed">
            Flux demandé : {metadata.name}
          </Text>
        )}

        <Group justify="flex-end">
          <Button variant="subtle" color="gray" onClick={cancelPendingPlayback}>
            Annuler
          </Button>
          <Button
            color={isActive ? 'orange' : 'teal'}
            onClick={confirmPendingPlayback}
          >
            Lancer quand même
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
