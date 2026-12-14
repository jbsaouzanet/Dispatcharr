import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import PlaybackConflictModal from '../PlaybackConflictModal';
import useVideoStore from '../../store/useVideoStore';

describe('PlaybackConflictModal', () => {
  beforeEach(() => {
    useVideoStore.setState({
      isVisible: false,
      streamUrl: null,
      contentType: 'live',
      metadata: null,
      pendingPlayback: null,
    });
  });

  it('renders nothing when there is no pending conflict', () => {
    const { container } = render(
      <MantineProvider>
        <PlaybackConflictModal />
      </MantineProvider>
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('allows confirming or cancelling an imminent DVR warning', () => {
    useVideoStore.setState({
      pendingPlayback: {
        url: 'http://localhost/proxy/ts/stream/ch-uuid',
        type: 'live',
        metadata: { name: 'Arte' },
        conflict: {
          has_conflict: true,
          severity: 'warning',
          active_recording: null,
          upcoming_recording: {
            id: 42,
            title: 'JT 20h',
            channel_name: 'France 2',
            start_time: '2026-12-14T20:00:00Z',
            end_time: '2026-12-14T20:45:00Z',
            starts_in_seconds: 180,
          },
        },
      },
    });

    render(
      <MantineProvider>
        <PlaybackConflictModal />
      </MantineProvider>
    );

    expect(screen.getByText(/Enregistrement TV imminent/)).toBeInTheDocument();
    expect(screen.getByText(/JT 20h \(France 2\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Lancer quand même' }));
    expect(useVideoStore.getState().isVisible).toBe(true);
    expect(useVideoStore.getState().pendingPlayback).toBeNull();
  });
});
