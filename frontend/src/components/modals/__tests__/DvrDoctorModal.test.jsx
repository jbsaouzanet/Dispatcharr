import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('lucide-react', () => ({
  Stethoscope: () => <svg data-testid="icon-stethoscope" />,
}));

vi.mock('../../../utils/notificationUtils.js', () => ({
  showNotification: vi.fn(),
}));

vi.mock('../../../api.js', () => ({
  default: {
    previewDvrDoctor: vi.fn(),
    runDvrDoctor: vi.fn(),
  },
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
    Loader: () => <span>Loading</span>,
    Modal: ({ children, opened, title }) =>
      opened ? (
        <div data-testid="modal">
          <div>{title}</div>
          {children}
        </div>
      ) : null,
    ScrollArea,
    Stack: ({ children }) => <div>{children}</div>,
    Text: ({ children }) => <span>{children}</span>,
  };
});

import API from '../../../api.js';
import DvrDoctorModal from '../DvrDoctorModal';

describe('DvrDoctorModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(API.previewDvrDoctor).mockResolvedValue({
      restored_count: 2,
      repaired_count: 1,
      broken_db_count: 0,
      restored_items: [
        {
          title: 'NFL — Packers / Bills',
          file_name: '20261214_011500.mkv',
          start_time: '2026-12-14T01:15:00Z',
          clips_count: 1,
          size_bytes: 4000000000,
        },
      ],
      repaired_items: [],
    });
    vi.mocked(API.runDvrDoctor).mockResolvedValue({
      restored_count: 2,
      repaired_count: 1,
      removed_broken_count: 0,
    });
  });

  it('scans orphaned recordings and triggers DVR Doctor restore', async () => {
    const onClose = vi.fn();
    const onCompleted = vi.fn();
    render(
      <DvrDoctorModal opened={true} onClose={onClose} onCompleted={onCompleted} />
    );

    await waitFor(() => {
      expect(screen.getByText('NFL — Packers / Bills')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Restore 2 Recordings'));

    await waitFor(() => {
      expect(API.runDvrDoctor).toHaveBeenCalledWith({
        cleanup_missing_db: false,
      });
    });
    expect(onCompleted).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
