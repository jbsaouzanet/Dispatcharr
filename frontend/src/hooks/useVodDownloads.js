import { useCallback, useEffect, useRef, useState } from 'react';
import API from '../api';
import useAuthStore from '../store/auth';
import { USER_LEVELS } from '../constants';
import { showNotification } from '../utils/notificationUtils';

/** Same source rule as the play and copy-link URLs. */
const sourceOf = (provider) => {
  if (!provider) return {};
  if (provider.stream_id) return { stream_id: provider.stream_id };
  return { m3u_account_id: provider.m3u_account?.id };
};

const labelOf = (item) => {
  if (item.status === 'queued' || item.status === 'downloading')
    return 'En file';
  if (item.status === 'done' && item.file_exists) return 'Téléchargé';
  return null;
};

/** Offline downloads for the VOD modals; administrators only. */
const useVodDownloads = (opened) => {
  const isAdmin = useAuthStore((s) => s.user?.user_level >= USER_LEVELS.ADMIN);
  const [labels, setLabels] = useState({});
  const [pending, setPending] = useState(false);
  // The ref stops a second click that arrives before the next render.
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    const items = (await API.getDownloads()) || [];
    setLabels(
      Object.fromEntries(
        items.map((item) => [item.content_uuid, labelOf(item)])
      )
    );
  }, []);

  useEffect(() => {
    if (opened && isAdmin) refresh();
  }, [opened, isAdmin, refresh]);

  const send = async (contentType, uuids, provider) => {
    const result = await API.createDownloads({
      content_type: contentType,
      content_uuids: uuids,
      ...sourceOf(provider),
    });
    if (!result) return false;
    showNotification({
      title: 'Téléchargements',
      message: `${result.created} ajouté(s), ${result.skipped} déjà présent(s)`,
      color: 'green',
    });
    await refresh();
    return true;
  };

  const download = async (contentType, uuids, provider) => {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    try {
      return await send(contentType, uuids, provider);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return { isAdmin, labels, pending, download };
};

export default useVodDownloads;
