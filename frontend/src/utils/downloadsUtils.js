import { folderUrl } from './hostFolder';

export const formatSize = (bytes) => {
  if (!bytes) return '';
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} Mo`;
  return `${(bytes / 1024 ** 3).toFixed(1)} Go`;
};

export const stateOf = (item) => {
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

const isActive = (item) => ['queued', 'downloading'].includes(item.status);

const plural = (count) => `${count} épisode${count > 1 ? 's' : ''}`;

export const summaryOf = (items) => {
  const active = items.filter(isActive).length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const done = items.filter((item) => item.status === 'done').length;
  return [
    active ? `${done}/${items.length} terminés` : done && plural(done),
    active && `${active} en cours`,
    failed && `${failed} en échec`,
  ]
    .filter(Boolean)
    .join(' · ');
};

/** Link showing the first file on disk, which opens the folder holding it. */
export const folderOf = (items) => {
  const present = items.filter(
    (item) => item.file_exists && item.relative_path
  );
  const target =
    present.find((item) => item.relative_path.startsWith('koofr/')) ??
    present[0];
  return target ? folderUrl('telechargements', target.relative_path) : null;
};

// Content that left the catalog is still recognised by where its file is.
const fromPath = (item) => {
  const match = (item.relative_path || '').match(
    /Séries\/([^/]+)\/(?:Saison (\d+)\/)?/
  );
  return {
    name: match?.[1] ?? item.title,
    season: match?.[2] ? Number(match[2]) : null,
  };
};

/** One group per series and per movie, in the order they were first asked. */
export const groupDownloads = (items) => {
  const groups = new Map();
  items.forEach((item) => {
    const isSeries = item.content_type === 'episode';
    const media = item.media ?? (isSeries ? fromPath(item) : null);
    const key = isSeries ? `series:${media.name}` : `movie:${item.id}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        isSeries,
        name: media?.name ?? item.title,
        media: item.media ?? null,
        items: [],
      });
    }
    const group = groups.get(key);
    group.media ??= item.media ?? null;
    group.items.push({ ...item, media });
  });
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
};

export const seasonsOf = (group) => {
  const seasons = new Map();
  [...group.items]
    .sort(
      (a, b) =>
        (a.media.season ?? 0) - (b.media.season ?? 0) ||
        (a.media.episode ?? 0) - (b.media.episode ?? 0)
    )
    .forEach((item) => {
      const number = item.media.season ?? null;
      if (!seasons.has(number)) seasons.set(number, []);
      seasons.get(number).push(item);
    });
  return [...seasons.entries()].map(([number, items]) => ({ number, items }));
};

export const episodeLabel = (item) =>
  item.media.episode != null && item.media.episode_name
    ? `E${String(item.media.episode).padStart(2, '0')} · ${item.media.episode_name}`
    : item.title;
