import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('lucide-react', () => ({
  FolderSync: () => <svg data-testid="icon-folder-sync" />,
  Info: () => <svg data-testid="icon-info" />,
}));

vi.mock('../../../utils/notificationUtils.js', () => ({
  showNotification: vi.fn(),
}));

vi.mock('../../../utils/tables/StreamsTableUtils.js', () => ({
  autoImportChannels: vi.fn(),
  getChannelNumberValue: vi.fn((mode, val) =>
    mode === 'provider' ? null : Number(val)
  ),
  getChannelProfileIds: vi.fn((ids) => (ids?.includes('all') ? [0] : ids)),
  getStreamFilterOptions: vi
    .fn()
    .mockResolvedValue({ groups: ['CANADA', 'SPORT FR'], m3u_accounts: [] }),
  previewAutoImportChannels: vi.fn(),
}));

vi.mock('@mantine/core', () => {
  const ScrollArea = ({ children }) => <div>{children}</div>;
  ScrollArea.Autosize = ({ children }) => <div>{children}</div>;

  return {
    Alert: ({ children }) => <div data-testid="alert">{children}</div>,
    Badge: ({ children }) => <span data-testid="badge">{children}</span>,
    Button: ({ children, onClick, disabled }) => (
      <button onClick={onClick} disabled={disabled}>
        {children}
      </button>
    ),
    Checkbox: ({ label, checked, onChange }) => (
      <label>
        <input
          type="checkbox"
          checked={checked ?? false}
          onChange={(e) =>
            onChange({ currentTarget: { checked: e.target.checked } })
          }
        />
        {label}
      </label>
    ),
    Divider: () => <hr />,
    Group: ({ children }) => <div>{children}</div>,
    Loader: () => <span>Loading</span>,
    Modal: ({ children, opened, title }) =>
      opened ? (
        <div data-testid="modal">
          <div>{title}</div>
          {children}
        </div>
      ) : null,
    MultiSelect: ({ label }) => <div data-testid={`multiselect-${label}`} />,
    NumberInput: ({ label, value, onChange }) => (
      <input
        aria-label={label}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    ),
    Radio: ({ value, label }) => (
      <label>
        <input type="radio" value={value} />
        {label}
      </label>
    ),
    RadioGroup: ({ children, label }) => (
      <div>
        {label}
        {children}
      </div>
    ),
    ScrollArea,
    Stack: ({ children }) => <div>{children}</div>,
    Text: ({ children }) => <span>{children}</span>,
  };
});

import * as StreamsTableUtils from '../../../utils/tables/StreamsTableUtils.js';
import AutoImportChannelsModal from '../AutoImportChannelsModal';

describe('AutoImportChannelsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(StreamsTableUtils.previewAutoImportChannels).mockResolvedValue({
      stream_count: 12,
      group_count: 2,
      groups: [
        { name: 'CANADA', count: 7 },
        { name: 'SPORT FR', count: 5 },
      ],
    });
    vi.mocked(StreamsTableUtils.autoImportChannels).mockResolvedValue({
      status: 'started',
      stream_count: 12,
      group_count: 2,
      task_id: 'task-1',
    });
  });

  it('loads preview and submits auto-import with provider categories', async () => {
    const onClose = vi.fn();
    render(
      <AutoImportChannelsModal
        opened={true}
        onClose={onClose}
        m3uOptions={[{ value: '1', label: 'Atlas' }]}
        groupOptions={['CANADA', 'SPORT FR']}
        channelProfiles={[{ id: 1, name: 'Default' }]}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText('12 stream(s) across 2 category(ies)')
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Auto-Import 12 Channels'));

    await waitFor(() => {
      expect(StreamsTableUtils.autoImportChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          only_unassigned: true,
          hide_stale: true,
          skip_duplicate_names: true,
        })
      );
    });
    expect(onClose).toHaveBeenCalled();
  });
});
