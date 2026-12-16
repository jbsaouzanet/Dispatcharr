const CHUNK_RELOAD_KEY = 'dispatcharr_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const CHUNK_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Loading chunk [\w-]+ failed/i,
];

/**
 * Returns true when an error was caused by failing to load a code-split JS/CSS
 * chunk (typically because a stale tab requested a hashed asset from an older build).
 */
export function isChunkLoadError(error) {
  if (!error) return false;
  if (error.name === 'ChunkLoadError') return true;
  const message = typeof error === 'string' ? error : error.message;
  if (!message) return false;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Reloads the page at most once within the cooldown window so an open tab from
 * a previous build picks up the new index.html without risking a reload loop.
 */
export function tryReloadForChunkError({
  storage = typeof window !== 'undefined' ? window.sessionStorage : null,
  reload = typeof window !== 'undefined'
    ? () => window.location.reload()
    : null,
  now = () => Date.now(),
} = {}) {
  if (!storage || !reload) return false;

  try {
    const currentTime = now();
    const lastReloadAt = Number(storage.getItem(CHUNK_RELOAD_KEY));
    if (
      Number.isFinite(lastReloadAt) &&
      lastReloadAt > 0 &&
      currentTime - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS
    ) {
      return false;
    }

    storage.setItem(CHUNK_RELOAD_KEY, String(currentTime));
    reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * Registers Vite's preloadError listener so failed dynamic asset preloads
 * trigger the same guarded one-time reload.
 */
export function registerChunkErrorHandler(target = window) {
  if (!target?.addEventListener) return () => {};

  const handlePreloadError = (event) => {
    if (tryReloadForChunkError()) {
      event.preventDefault();
    }
  };

  target.addEventListener('vite:preloadError', handlePreloadError);
  return () =>
    target.removeEventListener('vite:preloadError', handlePreloadError);
}
