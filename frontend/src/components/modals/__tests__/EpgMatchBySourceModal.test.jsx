import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import EpgMatchBySourceModal from '../EpgMatchBySourceModal';
import API from '../../../api';
import useEPGsStore from '../../../store/epgs';
import useChannelsStore from '../../../store/channels';

vi.mock('../../../api', () => ({
  default: {
    matchEpgBySource: vi.fn(),
  },
}));

vi.mock('../../../store/epgs', () => ({
  default: vi.fn(),
}));

vi.mock('../../../store/channels', () => ({
  default: vi.fn(),
}));

vi.mock('../../../utils/notificationUtils', () => ({
  showNotification: vi.fn(),
}));

const renderModal = (props) =>
  render(
    <MantineProvider>
      <EpgMatchBySourceModal {...props} />
    </MantineProvider>
  );

describe('EpgMatchBySourceModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEPGsStore.mockImplementation((sel) =>
      sel({
        epgs: {
          4: {
            id: 4,
            name: 'xmltvfr',
            source_type: 'xmltv',
            is_active: true,
            epg_data_count: 401,
          },
          1: {
            id: 1,
            name: 'Atlas',
            source_type: 'xmltv',
            is_active: true,
            epg_data_count: 2548,
          },
        },
        fetchEPGs: vi.fn(),
      })
    );
    useChannelsStore.mockImplementation((sel) =>
      sel({
        channelGroups: {
          2: { id: 2, name: 'FRANCE HD', hasChannels: true },
          6: { id: 6, name: 'SPORT FR', hasChannels: true },
          27: { id: 27, name: 'USA', hasChannels: true },
        },
      })
    );
  });

  it('preselects xmltvfr and supports preview + apply match', async () => {
    API.matchEpgBySource
      .mockResolvedValueOnce({
        epg_source_id: 4,
        epg_source_name: 'xmltvfr',
        dry_run: true,
        matched: 120,
        updated: 118,
        skipped: 10,
        by_method: { clean_name: 90, tvg_id: 25, fuzzy: 5 },
        sample_matches: [
          {
            channel_id: 1,
            channel_number: 1,
            channel_name: 'TF1 HD',
            epg_name: 'TF1',
            epg_tvg_id: 'TF1.fr',
            method: 'clean_name',
          },
        ],
      })
      .mockResolvedValueOnce({
        epg_source_id: 4,
        epg_source_name: 'xmltvfr',
        dry_run: false,
        matched: 120,
        updated: 118,
        skipped: 10,
        refresh_started: true,
      });

    const onClose = vi.fn();
    const onMatched = vi.fn();

    renderModal({ opened: true, onClose, onMatched });

    fireEvent.click(
      screen.getByRole('button', { name: /Select FR & Sport FR groups/i })
    );
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));

    await waitFor(() => {
      expect(API.matchEpgBySource).toHaveBeenCalledWith({
        epg_source_id: 4,
        reference_epg_source_id: 1,
        group_ids: [2, 6],
        only_unmapped: false,
        dry_run: true,
        refresh_after: false,
      });
      expect(screen.getByText(/120\s*matched/)).toBeInTheDocument();
      expect(screen.getByText(/TF1\.fr/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Match EPG$/i }));

    await waitFor(() => {
      expect(API.matchEpgBySource).toHaveBeenLastCalledWith({
        epg_source_id: 4,
        reference_epg_source_id: 1,
        group_ids: [2, 6],
        only_unmapped: false,
        dry_run: false,
        refresh_after: true,
      });
      expect(onMatched).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
