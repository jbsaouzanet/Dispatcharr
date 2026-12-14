import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Modal,
  Stack,
  Text,
} from '@mantine/core';
import dayjs from 'dayjs';
import { CircleAlert } from 'lucide-react';
import { computeConflictTimeline } from '../../utils/recordingConflicts';

function formatShortTime(iso) {
  if (!iso) return '';
  const d = dayjs(iso);
  return d.isValid() ? d.format('HH:mm') : '';
}

function toDatetimeLocalValue(iso) {
  if (!iso) return '';
  const d = dayjs(iso);
  return d.isValid() ? d.format('YYYY-MM-DDTHH:mm') : '';
}

export default function RecordingConflictModal({
  opened,
  onClose,
  conflictData,
  programTitle,
  onResolve,
  submitting = false,
}) {
  const resolutions = useMemo(
    () => conflictData?.resolutions || [],
    [conflictData]
  );

  const defaultResolution = useMemo(
    () => resolutions.find((r) => r.recommended) || resolutions[0] || null,
    [resolutions]
  );

  const [hoveredResolution, setHoveredResolution] = useState(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualStart, setManualStart] = useState('');
  const [manualEnd, setManualEnd] = useState('');
  const [manualError, setManualError] = useState('');

  useEffect(() => {
    if (!opened || !conflictData) return;
    setHoveredResolution(null);
    setManualOpen(false);
    setManualError('');
    setManualStart(toDatetimeLocalValue(conflictData.proposed_start_time));
    setManualEnd(toDatetimeLocalValue(conflictData.proposed_end_time));
  }, [opened, conflictData]);

  if (!opened || !conflictData) {
    return null;
  }

  const previewResolution = hoveredResolution || defaultResolution;
  const timeline = computeConflictTimeline(conflictData, previewResolution);
  const beforeConflicts = conflictData.before_conflicts || [];
  const afterConflicts = conflictData.after_conflicts || [];
  const coveringConflicts = conflictData.covering_conflicts || [];
  const anyStarted = [...beforeConflicts, ...coveringConflicts].some(
    (c) => c.has_started
  );

  const handleManualSubmit = () => {
    const startIso = dayjs(manualStart);
    const endIso = dayjs(manualEnd);
    if (!startIso.isValid() || !endIso.isValid() || !endIso.isAfter(startIso)) {
      setManualError("L'heure de fin doit être postérieure à l'heure de début.");
      return;
    }
    setManualError('');
    onResolve?.({
      mode: 'manual',
      action: 'manual_adjust',
      proposed_start_time: startIso.toISOString(),
      proposed_end_time: endIso.toISOString(),
      adjustments: [],
    });
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Conflit d'enregistrement (1 session max)"
      centered
      size="lg"
      zIndex={10000}
      styles={{
        content: { backgroundColor: '#18181B', color: '#ffffff' },
        header: { backgroundColor: '#18181B', color: '#ffffff' },
        title: { color: '#ffffff', fontWeight: 600 },
      }}
    >
      <Stack gap="md">
        <Alert
          color="orange"
          variant="light"
          icon={<CircleAlert size={16} />}
          title={`Chevauchement détecté pour « ${programTitle || 'Nouvel enregistrement'} »`}
        >
          <Text size="xs">
            Ce profil n&apos;autorise qu&apos;une seule session simultanée.
            {anyStarted
              ? " L'enregistrement précédent a déjà commencé : il ne peut pas être coupé."
              : ' Choisis comment répartir le créneau :'}
          </Text>
        </Alert>

        {/* Mini-timeline */}
        <Box
          style={{
            backgroundColor: '#27272A',
            borderRadius: '8px',
            padding: '12px',
          }}
        >
          <Group justify="space-between" mb={6}>
            <Text size="xs" c="dimmed">
              Aperçu de la timeline ({formatShortTime(new Date(timeline.minMs).toISOString())} →{' '}
              {formatShortTime(new Date(timeline.maxMs).toISOString())})
            </Text>
            <Badge size="xs" color="teal" variant="light">
              {timeline.keptMinutes} / {timeline.totalMinutes} min conservées
            </Badge>
          </Group>

          <Stack gap={6}>
            {timeline.items.map((item) => (
              <Box key={item.id}>
                <Group justify="space-between" mb={2}>
                  <Text size="xs" fw={500}>
                    {item.title} ({item.channel_name})
                    {item.has_started ? ' • En cours' : ''}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {formatShortTime(item.start_time)}–{formatShortTime(item.end_time)}
                  </Text>
                </Group>
                <Box
                  style={{
                    position: 'relative',
                    height: '10px',
                    backgroundColor: '#3F3F46',
                    borderRadius: '4px',
                    overflow: 'hidden',
                  }}
                >
                  <Box
                    style={{
                      position: 'absolute',
                      left: `${item.originalBar.leftPct}%`,
                      width: `${item.originalBar.widthPct}%`,
                      height: '100%',
                      backgroundColor: 'rgba(234, 88, 12, 0.3)',
                    }}
                  />
                  {item.effectiveBar && (
                    <Box
                      style={{
                        position: 'absolute',
                        left: `${item.effectiveBar.leftPct}%`,
                        width: `${item.effectiveBar.widthPct}%`,
                        height: '100%',
                        backgroundColor: item.has_started ? '#DC2626' : '#EA580C',
                      }}
                    />
                  )}
                </Box>
              </Box>
            ))}

            <Box>
              <Group justify="space-between" mb={2}>
                <Text size="xs" fw={600} c="teal.3">
                  Nouveau : {programTitle || 'Programme sélectionné'}
                </Text>
                <Text size="xs" c="teal.3">
                  {formatShortTime(
                    previewResolution?.proposed_start_time ||
                      conflictData.proposed_start_time
                  )}
                  –
                  {formatShortTime(
                    previewResolution?.proposed_end_time ||
                      conflictData.proposed_end_time
                  )}
                </Text>
              </Group>
              <Box
                style={{
                  position: 'relative',
                  height: '12px',
                  backgroundColor: '#3F3F46',
                  borderRadius: '4px',
                  overflow: 'hidden',
                }}
              >
                <Box
                  style={{
                    position: 'absolute',
                    left: `${timeline.originalProposedBar.leftPct}%`,
                    width: `${timeline.originalProposedBar.widthPct}%`,
                    height: '100%',
                    backgroundColor: 'rgba(59, 168, 130, 0.25)',
                  }}
                />
                <Box
                  style={{
                    position: 'absolute',
                    left: `${timeline.effectiveProposedBar.leftPct}%`,
                    width: `${timeline.effectiveProposedBar.widthPct}%`,
                    height: '100%',
                    backgroundColor: '#3BA882',
                  }}
                />
              </Box>
            </Box>
          </Stack>
        </Box>

        {/* 1-click resolutions */}
        <Stack gap="xs">
          {resolutions.map((res) => (
            <Button
              key={res.action}
              variant={res.recommended ? 'filled' : 'light'}
              color={res.mode === 'replace' ? 'red' : 'teal'}
              loading={submitting}
              onMouseEnter={() => setHoveredResolution(res)}
              onMouseLeave={() => setHoveredResolution(null)}
              onClick={() => onResolve?.(res)}
              styles={{
                root: { height: 'auto', padding: '10px 12px' },
                label: {
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  whiteSpace: 'normal',
                  textAlign: 'left',
                  gap: '2px',
                },
              }}
            >
              <Text size="sm" fw={600}>
                {res.label}
                {res.proposed_start_time && res.proposed_end_time
                  ? ` (${formatShortTime(res.proposed_start_time)}–${formatShortTime(res.proposed_end_time)})`
                  : ''}
              </Text>
              <Text size="xs" opacity={0.85}>
                {res.description}
              </Text>
            </Button>
          ))}

          {resolutions.length === 0 && (
            <Text size="xs" c="dimmed">
              Aucune fenêtre libre disponible : ajuste les horaires manuellement ci-dessous.
            </Text>
          )}
        </Stack>

        {/* Manual adjustment */}
        <Box>
          <Button
            variant="subtle"
            size="xs"
            color="gray"
            onClick={() => setManualOpen((v) => !v)}
          >
            {manualOpen
              ? 'Masquer les horaires manuels'
              : 'Ajuster manuellement les heures'}
          </Button>
          {manualOpen && (
            <Stack gap="xs" mt="xs">
              <Group grow>
                <label style={{ fontSize: '12px' }}>
                  Début
                  <input
                    type="datetime-local"
                    value={manualStart}
                    onChange={(e) => setManualStart(e.target.value)}
                    style={{
                      display: 'block',
                      width: '100%',
                      marginTop: '4px',
                      padding: '6px',
                      borderRadius: '4px',
                      backgroundColor: '#27272A',
                      color: '#fff',
                      border: '1px solid #3F3F46',
                    }}
                  />
                </label>
                <label style={{ fontSize: '12px' }}>
                  Fin
                  <input
                    type="datetime-local"
                    value={manualEnd}
                    onChange={(e) => setManualEnd(e.target.value)}
                    style={{
                      display: 'block',
                      width: '100%',
                      marginTop: '4px',
                      padding: '6px',
                      borderRadius: '4px',
                      backgroundColor: '#27272A',
                      color: '#fff',
                      border: '1px solid #3F3F46',
                    }}
                  />
                </label>
              </Group>
              {manualError && (
                <Text size="xs" c="red">
                  {manualError}
                </Text>
              )}
              <Button size="xs" color="teal" onClick={handleManualSubmit}>
                Appliquer ces horaires
              </Button>
            </Stack>
          )}
        </Box>

        <Group justify="flex-end">
          <Button variant="subtle" color="gray" onClick={onClose}>
            Annuler
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
