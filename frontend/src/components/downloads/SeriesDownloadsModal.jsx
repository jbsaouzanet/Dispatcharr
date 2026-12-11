import React, { useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Group,
  Image,
  Modal,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { vodLogoSrc } from '../../utils/cards/VODCardUtils.js';
import { isOnHost, openFolder } from '../../utils/hostFolder';
import {
  episodeLabel,
  folderOf,
  formatSize,
  seasonsOf,
  stateOf,
  summaryOf,
} from '../../utils/downloadsUtils';
import DownloadActions from './DownloadActions';

const Season = ({ season, actions }) => {
  const [unfolded, setUnfolded] = useState(false);
  const name =
    season.number == null ? 'Sans saison' : `Saison ${season.number}`;
  const folder = isOnHost() && folderOf(season.items);
  const Chevron = unfolded ? ChevronDown : ChevronRight;

  return (
    <Box style={{ borderTop: '1px solid var(--mantine-color-dark-4)' }} py="xs">
      <Group justify="space-between" wrap="nowrap">
        <UnstyledButton
          aria-expanded={unfolded}
          onClick={() => setUnfolded(!unfolded)}
          style={{ flex: 1 }}
        >
          <Group gap="sm">
            <Chevron size={16} />
            <Text fw={500}>{name}</Text>
            <Text size="sm" c="dimmed">
              {summaryOf(season.items)}
            </Text>
          </Group>
        </UnstyledButton>
        {folder && (
          <Button
            size="xs"
            variant="default"
            aria-label={`Ouvrir le dossier de la ${name.toLowerCase()}`}
            onClick={() => openFolder(folder)}
          >
            Ouvrir le dossier
          </Button>
        )}
      </Group>

      {unfolded && (
        <Stack gap={6} mt="xs" pl="xl">
          {season.items.map((item) => (
            <Group key={item.id} justify="space-between" wrap="nowrap">
              <Text size="sm" style={{ flex: 1 }}>
                {episodeLabel(item)}
              </Text>
              <Text size="xs" c="dimmed">
                {stateOf(item)}
              </Text>
              <Text size="xs" c="dimmed" w={50} ta="right">
                {formatSize(item.bytes_total)}
              </Text>
              <DownloadActions item={item} {...actions} />
            </Group>
          ))}
        </Stack>
      )}
    </Box>
  );
};

/** The downloaded seasons of a series, one under the other. */
const SeriesDownloadsModal = ({ group, onClose, actions }) => {
  const media = group?.media;
  const posterSrc = vodLogoSrc(media?.logo);

  return (
    <Modal
      opened={Boolean(group)}
      onClose={onClose}
      title={group?.name}
      size="xl"
      centered
    >
      {group && (
        <Stack gap="lg">
          <Group align="flex-start" wrap="nowrap">
            {posterSrc && (
              <Image src={posterSrc} w={160} fit="contain" alt="" />
            )}
            <Stack gap="xs" style={{ flex: 1 }}>
              <Title order={3}>{group.name}</Title>
              <Group gap="xs">
                {media?.year && <Badge color="blue">{media.year}</Badge>}
                {media?.rating && <Badge color="orange">{media.rating}</Badge>}
                <Badge color="purple">Series</Badge>
              </Group>
              {media?.genre && (
                <Text size="sm" c="dimmed">
                  {media.genre}
                </Text>
              )}
              {media?.description && (
                <Text size="sm" dir="auto">
                  {media.description}
                </Text>
              )}
            </Stack>
          </Group>
          <Box>
            {seasonsOf(group).map((season) => (
              <Season
                key={season.number ?? 'none'}
                season={season}
                actions={actions}
              />
            ))}
          </Box>
        </Stack>
      )}
    </Modal>
  );
};

export default SeriesDownloadsModal;
