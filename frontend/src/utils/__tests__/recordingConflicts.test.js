import { describe, it, expect, vi } from 'vitest';
import {
  computeConflictTimeline,
  findOverlappingRecordingsForProgram,
  getActiveRecordingWindows,
  parsePlaybackTarget,
  scheduleRecordingWithConflictCheck,
} from '../recordingConflicts';

describe('recordingConflicts utils', () => {
  it('parses live and vod proxy targets and ignores DVR playback', () => {
    expect(
      parsePlaybackTarget('http://localhost/api/channels/recordings/5/hls/index.m3u8', 'vod')
    ).toBeNull();

    expect(
      parsePlaybackTarget('http://localhost:5656/proxy/ts/stream/abc-123', 'live', {
        name: 'TF1',
      })
    ).toEqual({
      content_type: 'live',
      channel_uuid: 'abc-123',
    });

    expect(
      parsePlaybackTarget('http://localhost/proxy/vod/movie/mov-999', 'vod', {
        uuid: 'mov-999',
      })
    ).toEqual({
      content_type: 'movie',
      content_uuid: 'mov-999',
    });
  });

  it('extracts active recording windows and finds cross-channel overlaps', () => {
    const windows = getActiveRecordingWindows([
      {
        id: 1,
        channel: 10,
        start_time: '2026-12-14T20:00:00Z',
        end_time: '2026-12-14T21:30:00Z',
        custom_properties: { status: 'scheduled', program: { title: 'Film 1' } },
      },
      {
        id: 2,
        channel: 11,
        start_time: '2026-12-14T20:00:00Z',
        end_time: '2026-12-14T21:00:00Z',
        custom_properties: { status: 'completed' },
      },
    ]);
    expect(windows).toHaveLength(1);

    const overlaps = findOverlappingRecordingsForProgram(
      {
        startMs: Date.parse('2026-12-14T21:00:00Z'),
        endMs: Date.parse('2026-12-14T22:00:00Z'),
      },
      windows,
      12
    );
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0].title).toBe('Film 1');
  });

  it('delegates to onConflict when checkConflicts detects a conflict', async () => {
    const checkConflicts = vi.fn().mockResolvedValue({ has_conflict: true });
    const createRecordingFn = vi.fn();
    const onConflict = vi.fn();

    const res = await scheduleRecordingWithConflictCheck({
      payload: { channel: '2' },
      checkConflicts,
      createRecordingFn,
      onConflict,
    });

    expect(res.conflict).toBe(true);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(createRecordingFn).not.toHaveBeenCalled();
  });

  it('computes timeline percentages and kept minutes for cut_both resolution', () => {
    const timeline = computeConflictTimeline(
      {
        proposed_start_time: '2026-12-14T20:30:00Z',
        proposed_end_time: '2026-12-14T22:00:00Z',
        before_conflicts: [
          {
            id: 1,
            title: 'Avant',
            start_time: '2026-12-14T20:00:00Z',
            end_time: '2026-12-14T20:45:00Z',
          },
        ],
        after_conflicts: [
          {
            id: 2,
            title: 'Après',
            start_time: '2026-12-14T21:45:00Z',
            end_time: '2026-12-14T22:30:00Z',
          },
        ],
        covering_conflicts: [],
      },
      {
        mode: 'trim_existing',
        proposed_start_time: '2026-12-14T20:30:00Z',
        proposed_end_time: '2026-12-14T22:00:00Z',
        adjustments: [
          {
            id: 1,
            operation: 'trim_end',
            new_start_time: '2026-12-14T20:00:00Z',
            new_end_time: '2026-12-14T20:29:50Z',
          },
          {
            id: 2,
            operation: 'trim_start',
            new_start_time: '2026-12-14T22:00:10Z',
            new_end_time: '2026-12-14T22:30:00Z',
          },
        ],
      }
    );

    expect(timeline.items).toHaveLength(2);
    expect(timeline.keptMinutes).toBe(90);
    expect(timeline.totalMinutes).toBe(90);
    expect(timeline.effectiveProposedBar.widthPct).toBeGreaterThan(0);
  });
});
