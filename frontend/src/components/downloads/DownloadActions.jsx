import React from 'react';
import { Button, Group } from '@mantine/core';

/** Cancel, retry or delete one download. */
const DownloadActions = ({ item, onCancel, onRetry, onDelete }) => {
  const press = (action) => (event) => {
    event.stopPropagation();
    action(item);
  };
  return (
    <Group gap="xs" wrap="nowrap">
      {['queued', 'downloading'].includes(item.status) && (
        <Button size="xs" variant="outline" onClick={press(onCancel)}>
          Annuler
        </Button>
      )}
      {['failed', 'cancelled'].includes(item.status) && (
        <Button size="xs" variant="outline" onClick={press(onRetry)}>
          Réessayer
        </Button>
      )}
      <Button size="xs" variant="subtle" color="red" onClick={press(onDelete)}>
        Supprimer
      </Button>
    </Group>
  );
};

export default DownloadActions;
