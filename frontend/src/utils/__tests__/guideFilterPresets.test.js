import { describe, it, expect, beforeEach } from 'vitest';
import {
  GUIDE_FILTER_PRESETS_KEY,
  addGuideFilterPreset,
  deleteGuideFilterPreset,
  hasActiveGuideFilters,
  isPresetActive,
  loadGuideFilterPresets,
  normalizeGuideFilters,
  renameGuideFilterPreset,
  resolvePresetFilters,
  saveGuideFilterPresets,
  suggestPresetName,
} from '../guideFilterPresets';

describe('guideFilterPresets', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('normalizes filter values to canonical strings', () => {
    expect(normalizeGuideFilters()).toEqual({
      searchQuery: '',
      selectedGroupId: 'all',
      selectedProfileId: 'all',
    });
    expect(
      normalizeGuideFilters({
        searchQuery: 'Sport',
        selectedGroupId: 12,
        selectedProfileId: 4,
      })
    ).toEqual({
      searchQuery: 'Sport',
      selectedGroupId: '12',
      selectedProfileId: '4',
    });
  });

  it('detects whether any filter is active', () => {
    expect(
      hasActiveGuideFilters({
        searchQuery: '',
        selectedGroupId: 'all',
        selectedProfileId: 'all',
      })
    ).toBe(false);
    expect(
      hasActiveGuideFilters({
        searchQuery: 'News',
        selectedGroupId: 'all',
        selectedProfileId: 'all',
      })
    ).toBe(true);
    expect(
      hasActiveGuideFilters({
        searchQuery: '',
        selectedGroupId: '5',
        selectedProfileId: 'all',
      })
    ).toBe(true);
  });

  it('suggests readable names from selected filters', () => {
    const name = suggestPresetName({
      searchQuery: 'HD',
      selectedGroupId: '2',
      selectedProfileId: '7',
      channelGroups: { 2: { id: 2, name: 'Sports' } },
      profiles: { 7: { id: 7, name: 'Main' } },
    });
    expect(name).toBe('Sports • Main • HD');
  });

  it('adds, renames, deletes, and persists presets', () => {
    const { presets: added, preset } = addGuideFilterPreset([], {
      name: '  Soirée Ciné  ',
      searchQuery: 'Canal',
      selectedGroupId: '3',
      selectedProfileId: '1',
    });
    expect(preset).not.toBeNull();
    expect(preset.name).toBe('Soirée Ciné');
    expect(added).toHaveLength(1);

    saveGuideFilterPresets(added);
    const loaded = loadGuideFilterPresets();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      name: 'Soirée Ciné',
      searchQuery: 'Canal',
      selectedGroupId: '3',
      selectedProfileId: '1',
    });

    const renamed = renameGuideFilterPreset(loaded, preset.id, 'Cinéma');
    expect(renamed[0].name).toBe('Cinéma');

    const deleted = deleteGuideFilterPreset(renamed, preset.id);
    expect(deleted).toEqual([]);
  });

  it('rejects malformed localStorage payloads safely', () => {
    localStorage.setItem(GUIDE_FILTER_PRESETS_KEY, JSON.stringify({ bad: true }));
    expect(loadGuideFilterPresets()).toEqual([]);

    localStorage.setItem(
      GUIDE_FILTER_PRESETS_KEY,
      JSON.stringify([{ id: '1', name: '  ', searchQuery: 'x' }, null])
    );
    expect(loadGuideFilterPresets()).toEqual([]);
  });

  it('matches active preset accurately', () => {
    const preset = {
      id: 'p1',
      name: 'Sports',
      searchQuery: '',
      selectedGroupId: '5',
      selectedProfileId: 'all',
    };
    expect(
      isPresetActive(preset, {
        searchQuery: '',
        selectedGroupId: '5',
        selectedProfileId: 'all',
      })
    ).toBe(true);
    expect(
      isPresetActive(preset, {
        searchQuery: 'foo',
        selectedGroupId: '5',
        selectedProfileId: 'all',
      })
    ).toBe(false);
  });

  it('falls back gracefully if a stored group or profile was removed', () => {
    const resolved = resolvePresetFilters(
      {
        searchQuery: 'Foot',
        selectedGroupId: '999',
        selectedProfileId: '888',
      },
      {
        channelGroups: { 1: { id: 1, name: 'News', hasChannels: true } },
        profiles: { 2: { id: 2, name: 'Default' } },
        allowAllGroups: true,
      }
    );
    expect(resolved).toEqual({
      searchQuery: 'Foot',
      selectedGroupId: 'all',
      selectedProfileId: 'all',
    });
  });
});
