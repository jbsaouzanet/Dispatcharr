import { describe, it, expect } from 'vitest';
import {
  formatDurationCompact,
  getSearchScopeBounds,
  groupProgramsByLocalDay,
  normalizeEpgProgram,
  resolveProgramChannel,
} from '../epgProgramUtils';

describe('epgProgramUtils', () => {
  describe('normalizeEpgProgram', () => {
    it('extracts season/episode and timestamps from custom_properties', () => {
      const normalized = normalizeEpgProgram({
        id: 42,
        title: 'Severance',
        start_time: '2026-12-16T20:00:00Z',
        end_time: '2026-12-16T21:00:00Z',
        custom_properties: {
          season: 2,
          episode: 4,
          categories: ['Drama', 'Sci-Fi'],
        },
      });

      expect(normalized.season).toBe(2);
      expect(normalized.episode).toBe(4);
      expect(normalized.seasonEpisodeLabel).toBe('S02E04');
      expect(normalized.categories).toEqual(['Drama', 'Sci-Fi']);
      expect(normalized.startMs).toBe(Date.parse('2026-12-16T20:00:00Z'));
      expect(normalized.endMs).toBe(Date.parse('2026-12-16T21:00:00Z'));
    });
  });

  describe('resolveProgramChannel', () => {
    it('matches by search result channel id first, then tvg_id', () => {
      const ch1 = { id: 10, name: 'TF1' };
      const ch2 = { id: 20, name: 'Arte' };
      const channelById = new Map([
        [10, ch1],
        [20, ch2],
      ]);
      const channelIdByTvgId = new Map([['arte.fr', [20]]]);

      expect(
        resolveProgramChannel(
          { channels: [{ id: 10, name: 'TF1' }], tvg_id: 'arte.fr' },
          channelById,
          channelIdByTvgId
        )
      ).toBe(ch1);

      expect(
        resolveProgramChannel(
          { channels: [], tvg_id: 'arte.fr' },
          channelById,
          channelIdByTvgId
        )
      ).toBe(ch2);
    });
  });

  describe('getSearchScopeBounds', () => {
    const nowMs = Date.parse('2026-12-15T12:00:00Z');

    it('returns bounds for week and unbounded for all', () => {
      const week = getSearchScopeBounds('week', nowMs);
      expect(Date.parse(week.startAfter)).toBeLessThan(nowMs);
      expect(Date.parse(week.startBefore)).toBeGreaterThan(
        nowMs + 6 * 24 * 3600 * 1000
      );

      const all = getSearchScopeBounds('all', nowMs);
      expect(all.startAfter).toBeNull();
      expect(all.startBefore).toBeNull();
    });

    it('returns distinct consecutive day ranges for today and tomorrow', () => {
      const today = getSearchScopeBounds('today', nowMs);
      const tomorrow = getSearchScopeBounds('tomorrow', nowMs);
      expect(Date.parse(today.startBefore)).toBeLessThan(
        Date.parse(tomorrow.startAfter)
      );
      expect(Date.parse(tomorrow.startBefore)).toBeGreaterThan(
        Date.parse(tomorrow.startAfter)
      );
    });
  });

  describe('groupProgramsByLocalDay', () => {
    it('groups and sorts programs chronologically by local day', () => {
      const nowMs = new Date(2026, 11, 15, 10, 0, 0).getTime();
      const programs = [
        {
          id: 2,
          title: 'Tomorrow Evening',
          start_time: new Date(2026, 11, 16, 20, 30, 0).toISOString(),
          end_time: new Date(2026, 11, 16, 22, 0, 0).toISOString(),
        },
        {
          id: 1,
          title: 'Today Evening',
          start_time: new Date(2026, 11, 15, 21, 0, 0).toISOString(),
          end_time: new Date(2026, 11, 15, 22, 30, 0).toISOString(),
        },
      ];

      const groups = groupProgramsByLocalDay(programs, nowMs, 'MMM D');
      expect(groups).toHaveLength(2);
      expect(groups[0].dayLabel).toMatch(/^Today/);
      expect(groups[0].programs[0].title).toBe('Today Evening');
      expect(groups[1].dayLabel).toMatch(/^Tomorrow/);
      expect(groups[1].programs[0].title).toBe('Tomorrow Evening');
    });
  });

  describe('formatDurationCompact', () => {
    it('formats minutes and hours cleanly', () => {
      expect(formatDurationCompact(0, 45 * 60000)).toBe('45m');
      expect(formatDurationCompact(0, 120 * 60000)).toBe('2h');
      expect(formatDurationCompact(0, 105 * 60000)).toBe('1h 45m');
      expect(formatDurationCompact(100, 100)).toBeNull();
    });
  });
});
