import { readStoredJSON, writeStoredJSON } from '../hooks/useBrowserStorage';

export const GUIDE_FILTER_PRESETS_KEY = 'tvGuide.filterPresets';

/**
 * Normalize TV Guide filter values into canonical string shapes.
 */
export function normalizeGuideFilters(filters = {}) {
  return {
    searchQuery: typeof filters.searchQuery === 'string' ? filters.searchQuery : '',
    selectedGroupId: filters.selectedGroupId ? String(filters.selectedGroupId) : 'all',
    selectedProfileId: filters.selectedProfileId
      ? String(filters.selectedProfileId)
      : 'all',
  };
}

/**
 * Return true when at least one TV Guide filter is non-default.
 */
export function hasActiveGuideFilters(filters = {}) {
  const normalized = normalizeGuideFilters(filters);
  return (
    normalized.searchQuery !== '' ||
    normalized.selectedGroupId !== 'all' ||
    normalized.selectedProfileId !== 'all'
  );
}

/**
 * Suggest a readable default name from the active TV Guide filters.
 */
export function suggestPresetName({
  searchQuery = '',
  selectedGroupId = 'all',
  selectedProfileId = 'all',
  channelGroups = {},
  profiles = {},
  existingCount = 0,
} = {}) {
  const parts = [];
  if (selectedGroupId && selectedGroupId !== 'all') {
    const group =
      channelGroups[Number(selectedGroupId)] || channelGroups[selectedGroupId];
    if (group?.name) {
      parts.push(group.name);
    }
  }
  if (selectedProfileId && selectedProfileId !== 'all') {
    const profile =
      profiles[Number(selectedProfileId)] || profiles[selectedProfileId];
    if (profile?.name) {
      parts.push(profile.name);
    }
  }
  if (searchQuery && searchQuery.trim() !== '') {
    parts.push(searchQuery.trim());
  }
  if (parts.length > 0) {
    return parts.join(' • ');
  }
  return `Preset ${existingCount + 1}`;
}

/**
 * Load and validate saved TV Guide filter presets from localStorage.
 */
export function loadGuideFilterPresets() {
  const raw = readStoredJSON(GUIDE_FILTER_PRESETS_KEY, []);
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        item.name.trim() !== ''
    )
    .map((item) => ({
      id: item.id,
      name: item.name.trim(),
      ...normalizeGuideFilters(item),
    }));
}

/**
 * Persist TV Guide filter presets to localStorage.
 */
export function saveGuideFilterPresets(presets) {
  writeStoredJSON(GUIDE_FILTER_PRESETS_KEY, Array.isArray(presets) ? presets : []);
}

/**
 * Append a new preset if name is non-empty.
 */
export function addGuideFilterPreset(presets, payload) {
  const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
  if (!name) {
    return { presets, preset: null };
  }
  const preset = {
    id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    ...normalizeGuideFilters(payload),
  };
  return {
    presets: [...presets, preset],
    preset,
  };
}

/**
 * Rename an existing preset by id.
 */
export function renameGuideFilterPreset(presets, id, newName) {
  const trimmed = typeof newName === 'string' ? newName.trim() : '';
  if (!trimmed) {
    return presets;
  }
  return presets.map((preset) =>
    preset.id === id ? { ...preset, name: trimmed } : preset
  );
}

/**
 * Delete a preset by id.
 */
export function deleteGuideFilterPreset(presets, id) {
  return presets.filter((preset) => preset.id !== id);
}

/**
 * Return true when a preset matches the current active filters.
 */
export function isPresetActive(preset, currentFilters) {
  if (!preset) return false;
  const a = normalizeGuideFilters(preset);
  const b = normalizeGuideFilters(currentFilters);
  return (
    a.searchQuery === b.searchQuery &&
    a.selectedGroupId === b.selectedGroupId &&
    a.selectedProfileId === b.selectedProfileId
  );
}

/**
 * Resolve stored preset filters against currently available groups and profiles.
 */
export function resolvePresetFilters(
  preset,
  { channelGroups = {}, profiles = {}, allowAllGroups = true } = {}
) {
  const normalized = normalizeGuideFilters(preset);
  const groupKeys = Object.keys(channelGroups || {});
  const profileKeys = Object.keys(profiles || {});

  let selectedGroupId = normalized.selectedGroupId;
  if (selectedGroupId !== 'all' && groupKeys.length > 0) {
    const exists = Boolean(
      channelGroups[Number(selectedGroupId)] || channelGroups[selectedGroupId]
    );
    if (!exists) {
      if (!allowAllGroups) {
        const firstGroup = Object.values(channelGroups).find((g) => g?.hasChannels);
        selectedGroupId = firstGroup ? String(firstGroup.id) : 'all';
      } else {
        selectedGroupId = 'all';
      }
    }
  } else if (selectedGroupId === 'all' && !allowAllGroups && groupKeys.length > 0) {
    const firstGroup = Object.values(channelGroups).find((g) => g?.hasChannels);
    selectedGroupId = firstGroup ? String(firstGroup.id) : 'all';
  }

  let selectedProfileId = normalized.selectedProfileId;
  if (selectedProfileId !== 'all' && profileKeys.length > 0) {
    const exists = Boolean(
      profiles[Number(selectedProfileId)] || profiles[selectedProfileId]
    );
    if (!exists) {
      selectedProfileId = 'all';
    }
  }

  return {
    searchQuery: normalized.searchQuery,
    selectedGroupId,
    selectedProfileId,
  };
}
