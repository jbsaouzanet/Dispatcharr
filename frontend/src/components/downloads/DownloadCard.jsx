import React from 'react';
import {
  Badge,
  Box,
  Button,
  Card,
  CardSection,
  Group,
  Image,
  Stack,
  Text,
} from '@mantine/core';
import { Calendar, Play, Star } from 'lucide-react';
import { vodLogoSrc } from '../../utils/cards/VODCardUtils.js';
import { isOnHost, openFolder } from '../../utils/hostFolder';
import {
  folderOf,
  formatSize,
  stateOf,
  summaryOf,
} from '../../utils/downloadsUtils';
import DownloadActions from './DownloadActions';

/** A series or a movie, laid out like the cards of the VOD page. */
const DownloadCard = ({ group, onClick, actions }) => {
  const { media, name, isSeries, items } = group;
  const movie = isSeries ? null : items[0];
  const posterSrc = vodLogoSrc(media?.logo);
  const folder = movie && isOnHost() && folderOf(items);

  return (
    <Card
      shadow="sm"
      padding="md"
      radius="md"
      withBorder
      style={{
        cursor: isSeries ? 'pointer' : 'default',
        backgroundColor: '#27272A',
      }}
      onClick={isSeries ? onClick : undefined}
    >
      <CardSection>
        <Box pos="relative" h={300}>
          {posterSrc ? (
            <Image src={posterSrc} height={300} alt={name} fit="contain" />
          ) : (
            <Box
              h={300}
              display="flex"
              style={{
                backgroundColor: '#404040',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Play size={48} color="#666" />
            </Box>
          )}
          <Badge
            pos="absolute"
            bottom={8}
            left={8}
            color={isSeries ? 'purple' : 'green'}
          >
            {isSeries ? 'Series' : 'Movie'}
          </Badge>
        </Box>
      </CardSection>

      <Stack gap={8} mt="md">
        <Text fw={500}>{name}</Text>
        <Group gap={16}>
          {media?.year && (
            <Group gap={4}>
              <Calendar size={14} color="#666" />
              <Text size="xs" c="dimmed">
                {media.year}
              </Text>
            </Group>
          )}
          {media?.rating && (
            <Group gap={4}>
              <Star size={14} color="#666" />
              <Text size="xs" c="dimmed">
                {media.rating}
              </Text>
            </Group>
          )}
        </Group>
        {media?.genre && (
          <Text size="xs" c="dimmed" lineClamp={1}>
            {media.genre}
          </Text>
        )}

        {movie ? (
          <>
            <Group gap={8}>
              <Text size="xs">{stateOf(movie)}</Text>
              <Text size="xs" c="dimmed">
                {formatSize(movie.bytes_total)}
              </Text>
            </Group>
            {folder && (
              <Button
                size="xs"
                variant="default"
                onClick={() => openFolder(folder)}
              >
                Ouvrir le dossier
              </Button>
            )}
            <DownloadActions item={movie} {...actions} />
          </>
        ) : (
          <Text size="xs">{summaryOf(items)}</Text>
        )}
      </Stack>
    </Card>
  );
};

export default DownloadCard;
