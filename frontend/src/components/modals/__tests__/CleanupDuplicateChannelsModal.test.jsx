import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('lucide-react', () => ({
  AlertTriangle: () => <svg data-testid="icon-alert" />,
  Sparkles: () => <svg data-testid="icon-sparkles" />,
}));

vi.mock('../../../utils/notificationUtils.js', () => ({
  showNotification: vi.fn(),
}));

vi.mock('../../../utils/tables/ChannelsTableUtils.js', () => ({
  cleanupDuplicateChannels: vi.fn(),
  previewCleanupDuplicateChannels: vi.fn(),
}));

vi.mock('@mantine/core', () => {
  const ScrollArea = ({ children }) => <div>{children}</div>;
  ScrollArea.Autosize = ({ children }) => <div>{children}</div>;

  return {
    Alert: ({ children }) => <div>{children}</div>,
    Badge: ({ children }) => <span>{children}</span>,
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
    Loader: () => <span>Scanning</span>,
    Modal: ({ children, opened, title }) =>
      opened ? (
        <div data-testid="modal">
          <div>{title}</div>
          {children}
        </div>
      ) : null,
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

import * as ChannelsTableUtils from '../../../utils/tables/ChannelsTableUtils.js';
import CleanupDuplicateChannelsModal from '../CleanupDuplicateChannelsModal';

describe('CleanupDuplicateChannelsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(
      ChannelsTableUtils.previewCleanupDuplicateChannels
    ).mockResolvedValue({
      duplicate_groups: 2,
      channels_to_keep: 2,
      channels_to_delete: 3,
      sample_groups: [
        {
          name: 'BEIN SPORT 1',
          group_name: 'SPORT FR',
          keep_id: 1,
          keep_number: 10,
          remove_count: 2,
        },
      ],
    });
    vi.mocked(ChannelsTableUtils.cleanupDuplicateChannels).mockResolvedValue({
      deleted_count: 3,
      kept_groups: 2,
      merged_streams: 1,
    });
  });

  it('previews and executes duplicate channel cleanup', async () => {
    const onClose = vi.fn();
    const onCleaned = vi.fn();
    render(
      <CleanupDuplicateChannelsModal
        opened={true}
        onClose={onClose}
        onCleaned={onCleaned}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText('3 duplicate(s) to remove (2 kept)')
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Clean Up 3 Duplicates'));

    await waitFor(() => {
      expect(ChannelsTableUtils.cleanupDuplicateChannels).toHaveBeenCalledWith({
        match_mode: 'name_group',
        merge_streams: true,
      });
    });
    expect(onCleaned).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
