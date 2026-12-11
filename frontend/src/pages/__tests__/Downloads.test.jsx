import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import DownloadsPage from '../Downloads';
import API from '../../api';
import { openFolder } from '../../utils/hostFolder';

vi.mock('../../api', () => ({
  default: {
    getDownloads: vi.fn(),
    cancelDownload: vi.fn(),
    retryDownload: vi.fn(),
    deleteDownload: vi.fn(),
  },
}));

vi.mock('../../utils/hostFolder', async (original) => ({
  ...(await original()),
  openFolder: vi.fn(),
}));

const item = (fields) => ({
  id: 1,
  title: 'Dune (2021)',
  status: 'queued',
  bytes_done: 0,
  bytes_total: null,
  error: '',
  file_exists: false,
  ...fields,
});

const renderPage = () =>
  render(
    <MantineProvider>
      <DownloadsPage />
    </MantineProvider>
  );

describe('DownloadsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    API.getDownloads.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows an empty state and where files go', async () => {
    renderPage();

    expect(
      await screen.findByText('Aucun téléchargement')
    ).toBeInTheDocument();
    expect(screen.getByText(/~\/Koofr\/Dispatcharr/)).toBeInTheDocument();
  });

  it('shows the progress percentage', async () => {
    API.getDownloads.mockResolvedValue([
      item({ status: 'downloading', bytes_done: 45, bytes_total: 100 }),
    ]);
    renderPage();

    expect(await screen.findByText('En cours 45 %')).toBeInTheDocument();
  });

  it('shows why it failed and retries', async () => {
    API.getDownloads.mockResolvedValue([
      item({ status: 'failed', error: 'Espace disque insuffisant' }),
    ]);
    renderPage();

    expect(
      await screen.findByText('Échec : Espace disque insuffisant')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(API.retryDownload).toHaveBeenCalledWith(1));
  });

  it('cancels a queued download', async () => {
    API.getDownloads.mockResolvedValue([item()]);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(API.cancelDownload).toHaveBeenCalledWith(1));
  });

  it('says when a finished file was removed from disk', async () => {
    API.getDownloads.mockResolvedValue([item({ status: 'done' })]);
    renderPage();

    expect(await screen.findByText('Fichier supprimé')).toBeInTheDocument();
  });

  it('opens the folder of a finished download', async () => {
    API.getDownloads.mockResolvedValue([
      item({
        status: 'done',
        file_exists: true,
        relative_path: 'koofr/Films/Dune.mkv',
      }),
    ]);
    renderPage();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Ouvrir le dossier' })
    );
    expect(openFolder).toHaveBeenCalledWith(
      'dispatcharr-dossier://ouvrir/telechargements/koofr/Films/Dune.mkv'
    );
  });

  it('asks before deleting a file', async () => {
    API.getDownloads.mockResolvedValue([
      item({ status: 'done', file_exists: true }),
    ]);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Supprimer' }));
    expect(API.deleteDownload).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Supprimer le fichier' })
    );
    await waitFor(() => expect(API.deleteDownload).toHaveBeenCalledWith(1));
  });

  it('refreshes every 3 seconds and stops when closed', async () => {
    vi.useFakeTimers();
    const { unmount } = renderPage();
    await act(async () => {});
    expect(API.getDownloads).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(API.getDownloads).toHaveBeenCalledTimes(2);

    unmount();
    await vi.advanceTimersByTimeAsync(9000);
    expect(API.getDownloads).toHaveBeenCalledTimes(2);
  });
});
