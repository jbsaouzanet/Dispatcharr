import { readStoredJSON, writeStoredJSON } from '../hooks/useBrowserStorage';

export const GUIDE_GROUP_VARIANTS_KEY = 'tvGuide.groupVariants';
export const GUIDE_PREFERRED_VARIANTS_KEY = 'tvGuide.preferredVariantByGroup';

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isValidChannelId = (value) =>
  (typeof value === 'string' && value.trim() !== '') ||
  (typeof value === 'number' && Number.isFinite(value));

/**
 * Load whether TV Guide channel variant grouping is enabled (defaults to true).
 */
export function loadGroupVariantsEnabled() {
  const raw = readStoredJSON(GUIDE_GROUP_VARIANTS_KEY, true);
  return typeof raw === 'boolean' ? raw : true;
}

/**
 * Persist whether TV Guide channel variant grouping is enabled.
 */
export function saveGroupVariantsEnabled(enabled) {
  writeStoredJSON(GUIDE_GROUP_VARIANTS_KEY, Boolean(enabled));
}

/**
 * Load and validate the preferred channel variant ID map keyed by variant group key.
 */
export function loadPreferredVariants() {
  const raw = readStoredJSON(GUIDE_PREFERRED_VARIANTS_KEY, {});
  if (!isPlainObject(raw)) {
    return {};
  }

  const sanitized = Object.create(null);
  for (const [key, value] of Object.entries(raw)) {
    if (key && key !== '__proto__' && isValidChannelId(value)) {
      sanitized[key] = value;
    }
  }
  return { ...sanitized };
}

/**
 * Update and persist the preferred variant channel ID for a variant group key.
 */
export function savePreferredVariant(currentMap, groupKey, channelId) {
  const base = isPlainObject(currentMap) ? currentMap : {};
  if (
    typeof groupKey !== 'string' ||
    !groupKey ||
    groupKey === '__proto__' ||
    !isValidChannelId(channelId)
  ) {
    return base;
  }

  const next = {
    ...base,
    [groupKey]: channelId,
  };
  writeStoredJSON(GUIDE_PREFERRED_VARIANTS_KEY, next);
  return next;
}
