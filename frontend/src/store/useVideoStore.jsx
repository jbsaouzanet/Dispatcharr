// frontend/src/store/useVideoStore.js
import { create } from 'zustand';
import API from '../api';
import { showNotification } from '../utils/notificationUtils.js';
import { parsePlaybackTarget } from '../utils/recordingConflicts.js';

let playbackCheckSeq = 0;

/**
 * Global store to track whether a floating video is visible and which URL is playing.
 */
const useVideoStore = create((set, get) => ({
  isVisible: false,
  streamUrl: null,
  contentType: 'live', // 'live' for MPEG-TS streams, 'vod' for MP4/MKV files
  metadata: null, // Store additional metadata for VOD content
  pendingPlayback: null,

  showVideo: (url, type = 'live', metadata = null) => {
    const seq = ++playbackCheckSeq;
    const target = parsePlaybackTarget(url, type, metadata);

    if (
      !target ||
      metadata?.bypassConflictCheck ||
      typeof API?.checkPlaybackConflict !== 'function'
    ) {
      set({
        isVisible: true,
        streamUrl: url,
        contentType: type,
        metadata,
        pendingPlayback: null,
      });
      return;
    }

    API.checkPlaybackConflict(target)
      .then((conflict) => {
        if (seq !== playbackCheckSeq) return;
        if (
          conflict?.has_conflict &&
          (conflict.severity === 'blocked' || conflict.severity === 'warning')
        ) {
          set({
            pendingPlayback: { url, type, metadata, conflict },
          });
          return;
        }
        if (
          conflict?.severity === 'yield_download' &&
          conflict?.active_download
        ) {
          showNotification({
            title: 'Téléchargement VOD mis en pause',
            message: `${conflict.active_download.title} cède la session à la lecture et reprendra après.`,
            color: 'blue',
            autoClose: 4000,
          });
        }
        set({
          isVisible: true,
          streamUrl: url,
          contentType: type,
          metadata,
          pendingPlayback: null,
        });
      })
      .catch(() => {
        if (seq !== playbackCheckSeq) return;
        set({
          isVisible: true,
          streamUrl: url,
          contentType: type,
          metadata,
          pendingPlayback: null,
        });
      });
  },

  confirmPendingPlayback: () => {
    const pending = get().pendingPlayback;
    if (!pending) return;
    set({
      isVisible: true,
      streamUrl: pending.url,
      contentType: pending.type,
      metadata: pending.metadata,
      pendingPlayback: null,
    });
  },

  cancelPendingPlayback: () => {
    playbackCheckSeq += 1;
    set({ pendingPlayback: null });
  },

  hideVideo: () => {
    playbackCheckSeq += 1;
    set({
      isVisible: false,
      streamUrl: null,
      contentType: 'live',
      metadata: null,
      pendingPlayback: null,
    });
  },
}));

export default useVideoStore;
