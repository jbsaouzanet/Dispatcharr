import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import RecordingConflictModal from '../RecordingConflictModal';

describe('RecordingConflictModal', () => {
  const conflictData = {
    has_conflict: true,
    is_single_session: true,
    proposed_start_time: '2026-12-14T20:30:00Z',
    proposed_end_time: '2026-12-14T22:00:00Z',
    before_conflicts: [
      {
        id: 1,
        channel_name: 'TF1',
        title: 'Avant A',
        start_time: '2026-12-14T20:00:00Z',
        end_time: '2026-12-14T20:45:00Z',
        has_started: false,
      },
    ],
    after_conflicts: [
      {
        id: 2,
        channel_name: 'M6',
        title: 'Après C',
        start_time: '2026-12-14T21:45:00Z',
        end_time: '2026-12-14T22:30:00Z',
        has_started: false,
      },
    ],
    covering_conflicts: [],
    resolutions: [
      {
        mode: 'trim_existing',
        action: 'cut_both',
        label: 'Enregistrer en entier (couper fin d\'avant et début d\'après)',
        description: 'Conserve les horaires complets du nouveau programme.',
        recommended: true,
        proposed_start_time: '2026-12-14T20:30:00Z',
        proposed_end_time: '2026-12-14T22:00:00Z',
        adjustments: [],
      },
      {
        mode: 'trim_new',
        action: 'free_window',
        label: 'Garder les autres intacts (fenêtre libre uniquement)',
        description: 'Enregistre uniquement la fenêtre disponible.',
        recommended: false,
        proposed_start_time: '2026-12-14T20:45:10Z',
        proposed_end_time: '2026-12-14T21:44:50Z',
        adjustments: [],
      },
    ],
  };

  it('renders nothing when closed', () => {
    const { container } = render(
      <MantineProvider>
        <RecordingConflictModal
          opened={false}
          onClose={vi.fn()}
          conflictData={conflictData}
          programTitle="Film B"
          onResolve={vi.fn()}
        />
      </MantineProvider>
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('renders mini-timeline and calls onResolve when a resolution is clicked', () => {
    const onResolve = vi.fn();
    render(
      <MantineProvider>
        <RecordingConflictModal
          opened={true}
          onClose={vi.fn()}
          conflictData={conflictData}
          programTitle="Film B"
          onResolve={onResolve}
        />
      </MantineProvider>
    );

    expect(screen.getByText(/90 \/ 90 min conservées/)).toBeInTheDocument();
    expect(screen.getByText(/Avant A \(TF1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Après C \(M6\)/)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', {
        name: /Enregistrer en entier \(couper fin d'avant et début d'après\)/i,
      })
    );
    expect(onResolve).toHaveBeenCalledWith(conflictData.resolutions[0]);
  });
});
