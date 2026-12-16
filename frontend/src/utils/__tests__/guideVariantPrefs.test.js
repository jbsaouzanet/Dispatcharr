import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readStoredJSON, writeStoredJSON } from '../../hooks/useBrowserStorage';
import {
  GUIDE_GROUP_VARIANTS_KEY,
  GUIDE_PREFERRED_VARIANTS_KEY,
  loadGroupVariantsEnabled,
  saveGroupVariantsEnabled,
  loadPreferredVariants,
  savePreferredVariant,
} from '../guideVariantPrefs';

vi.mock('../../hooks/useBrowserStorage', () => ({
  readStoredJSON: vi.fn(),
  writeStoredJSON: vi.fn(),
}));

describe('guideVariantPrefs', () => {
  beforeEach(() => vi.clearAllMocks());

  it('defaults groupVariantsEnabled to true for non-boolean stored values', () => {
    readStoredJSON.mockReturnValueOnce('invalid');
    expect(loadGroupVariantsEnabled()).toBe(true);
    expect(readStoredJSON).toHaveBeenCalledWith(GUIDE_GROUP_VARIANTS_KEY, true);
  });

  it('returns false when stored groupVariantsEnabled is false', () => {
    readStoredJSON.mockReturnValueOnce(false);
    expect(loadGroupVariantsEnabled()).toBe(false);
  });

  it('persists groupVariantsEnabled as boolean', () => {
    saveGroupVariantsEnabled(false);
    expect(writeStoredJSON).toHaveBeenCalledWith(GUIDE_GROUP_VARIANTS_KEY, false);
  });

  it('validates preferredVariants map and rejects arrays/null', () => {
    readStoredJSON.mockReturnValueOnce(['bad']);
    expect(loadPreferredVariants()).toEqual({});
    readStoredJSON.mockReturnValueOnce(null);
    expect(loadPreferredVariants()).toEqual({});
    readStoredJSON.mockReturnValueOnce({ 'bein sports 1': 42, bad: null, nested: { a: 1 } });
    expect(loadPreferredVariants()).toEqual({ 'bein sports 1': 42 });
  });

  it('updates and persists preferred variant by groupKey', () => {
    const next = savePreferredVariant({ 'canal+': 10 }, 'bein sports 1', 42);
    expect(next).toEqual({ 'canal+': 10, 'bein sports 1': 42 });
    expect(writeStoredJSON).toHaveBeenCalledWith(GUIDE_PREFERRED_VARIANTS_KEY, next);
  });

  it('ignores non-string groupKey or null/undefined/blank channelId on save', () => {
    const current = { 'canal+': 10 };
    expect(savePreferredVariant(current, null, 42)).toEqual(current);
    expect(savePreferredVariant(current, 123, 42)).toEqual(current);
    expect(savePreferredVariant(current, '', 42)).toEqual(current);
    expect(savePreferredVariant(current, '__proto__', 42)).toEqual(current);
    expect(savePreferredVariant(current, 'bein sports 1', null)).toEqual(current);
    expect(savePreferredVariant(current, 'bein sports 1', undefined)).toEqual(current);
    expect(savePreferredVariant(current, 'bein sports 1', '')).toEqual(current);
    expect(savePreferredVariant(current, 'bein sports 1', '   ')).toEqual(current);
    expect(writeStoredJSON).not.toHaveBeenCalled();
  });

  it('rejects blank channelIds and __proto__ keys when loading preferredVariants', () => {
    const raw = JSON.parse('{"__proto__": 99, "bein sports 1": 42, "blank": "", "spaces": "   "}');
    readStoredJSON.mockReturnValueOnce(raw);
    const loaded = loadPreferredVariants();
    expect(loaded).toEqual({ 'bein sports 1': 42 });
    expect(Object.prototype.hasOwnProperty.call(loaded, '__proto__')).toBe(false);
  });
});
