import React, { useCallback, useEffect, useState } from 'react';
import { Box, SimpleGrid, Text, Title } from '@mantine/core';
import API from '../api';
import ConfirmationDialog from '../components/ConfirmationDialog';
import DownloadCard from '../components/downloads/DownloadCard';
import SeriesDownloadsModal from '../components/downloads/SeriesDownloadsModal';
import { groupDownloads } from '../utils/downloadsUtils';

const REFRESH_MS = 3000;

const DownloadsPage = () => {
  const [items, setItems] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const [openedKey, setOpenedKey] = useState(null);

  const refresh = useCallback(async () => {
    const result = await API.getDownloads();
    if (result) setItems(result);
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const run = async (action, id) => {
    await action(id);
    await refresh();
  };

  const confirmDelete = async () => {
    const { id } = toDelete;
    setToDelete(null);
    await run((value) => API.deleteDownload(value), id);
  };

  const groups = groupDownloads(items ?? []);
  const actions = {
    onCancel: (item) => run((id) => API.cancelDownload(id), item.id),
    onRetry: (item) => run((id) => API.retryDownload(id), item.id),
    onDelete: setToDelete,
  };

  return (
    <Box p="md">
      <Title order={3}>Téléchargements</Title>
      <Text size="sm" c="dimmed" mb="md">
        Vidéos terminées dans ~/Koofr/Dispatcharr — à ouvrir avec VLC
      </Text>

      {items && items.length === 0 && <Text>Aucun téléchargement</Text>}

      <SimpleGrid cols={{ base: 1, xs: 2, md: 3, lg: 4, xl: 6 }}>
        {groups.map((group) => (
          <DownloadCard
            key={group.key}
            group={group}
            onClick={() => setOpenedKey(group.key)}
            actions={actions}
          />
        ))}
      </SimpleGrid>

      <SeriesDownloadsModal
        group={groups.find((group) => group.key === openedKey) ?? null}
        onClose={() => setOpenedKey(null)}
        actions={actions}
      />

      <ConfirmationDialog
        opened={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={confirmDelete}
        title="Supprimer le téléchargement"
        message={`« ${toDelete?.title} » et son fichier seront supprimés.`}
        confirmLabel="Supprimer le fichier"
        cancelLabel="Garder"
      />
    </Box>
  );
};

export default DownloadsPage;
