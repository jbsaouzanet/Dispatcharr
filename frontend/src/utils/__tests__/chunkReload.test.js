import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isChunkLoadError,
  tryReloadForChunkError,
  registerChunkErrorHandler,
} from '../chunkReload';

describe('chunkReload', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  describe('isChunkLoadError', () => {
    it('detects dynamic import fetch failures across browsers', () => {
      expect(
        isChunkLoadError(
          new TypeError(
            'Failed to fetch dynamically imported module: /assets/VODModal-CDq_o4vK.js'
          )
        )
      ).toBe(true);
      expect(
        isChunkLoadError(
          new TypeError('error loading dynamically imported module')
        )
      ).toBe(true);
      expect(
        isChunkLoadError(new Error('Importing a module script failed.'))
      ).toBe(true);
      expect(
        isChunkLoadError({ name: 'ChunkLoadError', message: 'other' })
      ).toBe(true);
    });

    it('returns false for unrelated errors', () => {
      expect(isChunkLoadError(null)).toBe(false);
      expect(isChunkLoadError(new Error('Network Error'))).toBe(false);
      expect(isChunkLoadError(new TypeError('Cannot read properties'))).toBe(
        false
      );
    });
  });

  describe('tryReloadForChunkError', () => {
    it('reloads once and skips repeat reloads within cooldown', () => {
      const reload = vi.fn();
      let currentTime = 100_000;

      expect(
        tryReloadForChunkError({ reload, now: () => currentTime })
      ).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);

      currentTime += 5_000;
      expect(
        tryReloadForChunkError({ reload, now: () => currentTime })
      ).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);

      currentTime += 30_000;
      expect(
        tryReloadForChunkError({ reload, now: () => currentTime })
      ).toBe(true);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('returns false without throwing when storage fails', () => {
      const reload = vi.fn();
      const brokenStorage = {
        getItem: () => {
          throw new Error('SecurityError');
        },
        setItem: () => {
          throw new Error('SecurityError');
        },
      };

      expect(
        tryReloadForChunkError({ storage: brokenStorage, reload })
      ).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    });
  });

  describe('registerChunkErrorHandler', () => {
    it('listens for vite:preloadError and prevents default when reloading', () => {
      const target = new EventTarget();
      const originalReload = window.location.reload;
      const reloadSpy = vi.fn();
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...window.location, reload: reloadSpy },
      });

      const cleanup = registerChunkErrorHandler(target);
      const event = new Event('vite:preloadError', { cancelable: true });
      target.dispatchEvent(event);

      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);

      cleanup();
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...window.location, reload: originalReload },
      });
    });
  });
});
