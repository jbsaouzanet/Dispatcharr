import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../utils/cards/RecordingCardUtils.js', () => ({
  processRecording: vi.fn(),
}));

vi.mock('../../../utils/notificationUtils.js', () => ({
  showNotification: vi.fn(),
}));

vi.mock('lucide-react', () => ({
  AlertTriangle: () => <svg data-testid="icon-alert-triangle" />,
  Info: () => <svg data-testid="icon-info" />,
  Scissors: () => <svg data-testid="icon-scissors" />,
}));

vi.mock('@mantine/core', () => ({
  Alert: ({ children, title }) => (
    <div data-testid="alert">
      <div>{title}</div>
      <div>{children}</div>
    </div>
  ),
  Button: ({ children, onClick, disabled, loading }) => (
    <button onClick={onClick} disabled={disabled || loading}>
      {children}
    </button>
  ),
  Group: ({ children }) => <div>{children}</div>,
  Modal: ({ children, opened, onClose, title }) =>
    opened ? (
      <div data-testid="split-modal">
        <div data-testid="modal-title">{title}</div>
        <button data-testid="modal-close" onClick={onClose}>
          ×
        </button>
        {children}
      </div>
    ) : null,
  NumberInput: ({ label, value, onChange }) => (
    <label>
      {label}
      <input
        data-testid={`number-${label}`}
        type="number"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  ),
  SegmentedControl: ({ data, value, onChange }) => (
    <div data-testid="segmented" data-value={value}>
      {data.map((opt) => (
        <button
          key={opt.value}
          data-testid={`mode-${opt.value}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  ),
  Stack: ({ children }) => <div>{children}</div>,
  Switch: ({ label, checked, disabled, onChange }) => (
    <label>
      <input
        type="checkbox"
        aria-label={label}
        checked={Boolean(checked)}
        disabled={Boolean(disabled)}
        onChange={onChange}
      />
      {label}
    </label>
  ),
  Text: ({ children }) => <span>{children}</span>,
}));

import RecordingSplitModal from '../RecordingSplitModal';
import { processRecording } from '../../../utils/cards/RecordingCardUtils.js';
import { showNotification } from '../../../utils/notificationUtils.js';

describe('RecordingSplitModal', () => {
  const recording = {
    id: 42,
    custom_properties: {
      program: { title: 'NBA Finals Game 7' },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(processRecording).mockResolvedValue({ success: true, queued: true });
  });

  it('defaults to Quarters (Q1–Q4) with ad removal enabled and keeps original notice', () => {
    render(
      <RecordingSplitModal opened={true} onClose={vi.fn()} recording={recording} />
    );

    expect(screen.getByText('Original preserved')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Remove commercials (Comskip)')
    ).toBeChecked();
  });

  it('submits quarters mode with remove_ads=true', async () => {
    const onClose = vi.fn();
    render(
      <RecordingSplitModal opened={true} onClose={onClose} recording={recording} />
    );

    fireEvent.click(screen.getByText('Start Processing'));

    await waitFor(() => {
      expect(processRecording).toHaveBeenCalledWith(recording, {
        split_mode: 'quarters',
        remove_ads: true,
        keep_no_ads_full: false,
        part_minutes: 30,
        part_count: 4,
        delete_original: false,
      });
    });
    expect(showNotification).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('supports By Duration mode with custom preset selection', async () => {
    render(
      <RecordingSplitModal opened={true} onClose={vi.fn()} recording={recording} />
    );

    fireEvent.click(screen.getByTestId('mode-duration'));
    fireEvent.click(screen.getByText('45 min'));
    fireEvent.click(screen.getByText('Start Processing'));

    await waitFor(() => {
      expect(processRecording).toHaveBeenCalledWith(recording, {
        split_mode: 'duration',
        remove_ads: true,
        keep_no_ads_full: false,
        part_minutes: 45,
        part_count: 4,
        delete_original: false,
      });
    });
  });

  it('forces remove_ads=true and keep_no_ads_full=true in No-Ads Only mode', async () => {
    render(
      <RecordingSplitModal opened={true} onClose={vi.fn()} recording={recording} />
    );

    fireEvent.click(screen.getByTestId('mode-none'));
    const adSwitch = screen.getByLabelText('Remove commercials (Comskip)');
    expect(adSwitch).toBeDisabled();
    expect(adSwitch).toBeChecked();

    fireEvent.click(screen.getByText('Start Processing'));

    await waitFor(() => {
      expect(processRecording).toHaveBeenCalledWith(recording, {
        split_mode: 'none',
        remove_ads: true,
        keep_no_ads_full: true,
        part_minutes: 30,
        part_count: 4,
        delete_original: false,
      });
    });
  });

  it('passes delete_original=true and shows warning alert when enabled', async () => {
    render(
      <RecordingSplitModal opened={true} onClose={vi.fn()} recording={recording} />
    );

    const delSwitch = screen.getByLabelText('Delete original file after 100% completion');
    expect(delSwitch).not.toBeChecked();
    fireEvent.click(delSwitch);
    expect(screen.getByText('Original will be deleted')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Start Processing'));

    await waitFor(() => {
      expect(processRecording).toHaveBeenCalledWith(recording, {
        split_mode: 'quarters',
        remove_ads: true,
        keep_no_ads_full: false,
        part_minutes: 30,
        part_count: 4,
        delete_original: true,
      });
    });
  });
});
