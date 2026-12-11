import React, { useCallback, useEffect, useState } from 'react';
import {
  Box,
  Button,
  Group,
  Table,
  TableTbody,
  TableTd,
  TableTh,
  TableThead,
  TableTr,
  Text,
  Title,
} from '@mantine/core';
import API from '../api';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { folderUrl, isOnHost, openFolder } from '../utils/hostFolder';

const REFRESH_MS = 3000;

const formatSize = (bytes) => {
  if (!bytes) return '';
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} Mo`;
  return `${(bytes / 1024 ** 3).toFixed(1)} Go`;
};

const stateOf = (item) => {
  switch (item.status) {
    case 'downloading':
      return item.bytes_total
        ? `En cours ${Math.floor((item.bytes_done * 100) / item.bytes_total)} %`
        : `En cours ${formatSize(item.bytes_done)}`;
    case 'done':
      return item.file_exists ? 'Terminé' : 'Fichier supprimé';
    case 'failed':
      return `Échec : ${item.error}`;
    case 'cancelled':
      return 'Annulé';
    default:
      return item.error || 'En attente';
  }
};

const DownloadsPage = () => {
  const [items, setItems] = useState(null);
  const [toDelete, setToDelete] = useState(null);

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

  return (
    <Box p="md">
      <Title order={3}>Téléchargements</Title>
      <Text size="sm" c="dimmed" mb="md">
        Vidéos terminées dans ~/Koofr/Dispatcharr — à ouvrir avec VLC
      </Text>

      {items && items.length === 0 && <Text>Aucun téléchargement</Text>}

      {items && items.length > 0 && (
        <Table striped highlightOnHover>
          <TableThead>
            <TableTr>
              <TableTh>Titre</TableTh>
              <TableTh>État</TableTh>
              <TableTh>Taille</TableTh>
              <TableTh>Actions</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {items.map((item) => (
              <TableTr key={item.id}>
                <TableTd>{item.title}</TableTd>
                <TableTd>{stateOf(item)}</TableTd>
                <TableTd>{formatSize(item.bytes_total)}</TableTd>
                <TableTd>
                  <Group gap="xs">
                    {['queued', 'downloading'].includes(item.status) && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          run((id) => API.cancelDownload(id), item.id)
                        }
                      >
                        Annuler
                      </Button>
                    )}
                    {['failed', 'cancelled'].includes(item.status) && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          run((id) => API.retryDownload(id), item.id)
                        }
                      >
                        Réessayer
                      </Button>
                    )}
                    {isOnHost() && item.file_exists && (
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() =>
                          openFolder(
                            folderUrl('telechargements', item.relative_path)
                          )
                        }
                      >
                        Ouvrir le dossier
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="subtle"
                      color="red"
                      onClick={() => setToDelete(item)}
                    >
                      Supprimer
                    </Button>
                  </Group>
                </TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      )}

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
