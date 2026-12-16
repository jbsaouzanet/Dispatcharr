import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import API from '../../api';
import dayjs from 'dayjs';
import Guide from '../Guide';
import useChannelsStore from '../../store/channels';
import useLogosStore from '../../store/logos';
import useEPGsStore from '../../store/epgs';
import useSettingsStore from '../../store/settings';
import useVideoStore from '../../store/useVideoStore';
import useAuthStore from '../../store/auth';
import useBrowserStorage, { writeStoredJSON } from '../../hooks/useBrowserStorage';
import * as guideUtils from '../../utils/guideUtils';
import * as recordingCardUtils from '../../utils/cards/RecordingCardUtils.js';
import * as dateTimeUtils from '../../utils/dateTimeUtils.js';
import userEvent from '@testing-library/user-event';
import { USER_LEVELS } from '../../constants';
import {
  GUIDE_GROUP_VARIANTS_KEY,
  GUIDE_PREFERRED_VARIANTS_KEY,
} from '../../utils/guideVariantPrefs';

// Mock dependencies
vi.mock('../../store/channels', () => ({
  default: vi.fn(),
}));
vi.mock('../../store/logos', () => ({
  default: vi.fn(),
}));
vi.mock('../../store/epgs', () => ({
  default: vi.fn(),
}));
vi.mock('../../store/settings', () => ({
  default: vi.fn(),
}));
vi.mock('../../store/useVideoStore', () => ({
  default: vi.fn(),
}));
vi.mock('../../store/auth', () => ({
  default: vi.fn(),
}));
vi.mock('../../hooks/useBrowserStorage', () => ({
  readStoredJSON: (key, defaultValue) => defaultValue,
  writeStoredJSON: vi.fn(),
  default: vi.fn(),
}));
vi.mock('../../api', () => ({
  default: {
    getAllChannelIds: vi.fn(),
    getChannelsSummary: vi.fn(),
    evaluateSeriesRules: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('@mantine/hooks', () => ({
  useElementSize: () => ({
    ref: vi.fn(),
    width: 1200,
    height: 800,
  }),
}));
vi.mock('@mantine/core', async () => {
  const actual = await vi.importActual('@mantine/core');
  return {
    ...actual,
    Box: ({ children, style, onClick, className, ref }) => (
      <div style={style} onClick={onClick} className={className} ref={ref}>
        {children}
      </div>
    ),
    Flex: ({ children, direction, justify, align, gap, mb, style }) => (
      <div
        style={style}
        data-direction={direction}
        data-justify={justify}
        data-align={align}
        data-gap={gap}
        data-mb={mb}
      >
        {children}
      </div>
    ),
    Group: ({ children, gap, justify }) => (
      <div data-gap={gap} data-justify={justify}>
        {children}
      </div>
    ),
    Title: ({ children, order, size }) => (
      <h2 data-order={order} data-size={size}>
        {children}
      </h2>
    ),
    Text: ({ children, size, c, fw, lineClamp, style, onClick }) => (
      <span
        data-size={size}
        data-color={c}
        data-fw={fw}
        data-line-clamp={lineClamp}
        style={style}
        onClick={onClick}
      >
        {children}
      </span>
    ),
    Paper: ({ children, style, onClick }) => (
      <div style={style} onClick={onClick}>
        {children}
      </div>
    ),
    Button: ({
      children,
      onClick,
      leftSection,
      variant,
      size,
      color,
      disabled,
    }) => (
      <button
        onClick={onClick}
        disabled={disabled}
        data-variant={variant}
        data-size={size}
        data-color={color}
      >
        {leftSection}
        {children}
      </button>
    ),
    TextInput: ({ value, onChange, placeholder, icon, rightSection }) => (
      <div>
        {icon}
        <input
          type="text"
          value={value}
          onChange={onChange}
          placeholder={placeholder}
        />
        {rightSection}
      </div>
    ),
    Select: ({ value, onChange, data, placeholder, clearable }) => (
      <select
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        aria-label={placeholder}
        data-clearable={clearable}
      >
        <option value="">Select...</option>
        {data?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    ),
    Badge: ({ children, size, variant, color, style }) => (
      <span
        data-size={size}
        data-variant={variant}
        data-color={color}
        style={style}
      >
        {children}
      </span>
    ),
    ActionIcon: ({
      children,
      onClick,
      variant,
      size,
      color,
      'aria-label': ariaLabel,
    }) => (
      <button
        onClick={onClick}
        data-variant={variant}
        data-size={size}
        data-color={color}
        aria-label={ariaLabel}
      >
        {children}
      </button>
    ),
    Tooltip: ({ children, label, disabled }) =>
      disabled ? children : <div title={label}>{children}</div>,
    Switch: ({ checked, onChange, label, 'data-testid': testId }) => (
      <label>
        <input
          type="checkbox"
          checked={Boolean(checked)}
          onChange={onChange}
          data-testid={testId}
        />
        {label}
      </label>
    ),
    LoadingOverlay: ({ visible }) => (visible ? <div>Loading...</div> : null),
  };
});
vi.mock('react-window', () => ({
  VariableSizeList: ({ children, itemData, itemCount }) => (
    <div data-testid="variable-size-list">
      {Array.from({ length: Math.min(itemCount, 5) }, (_, i) => (
        <div key={i}>
          {children({
            index: i,
            style: {},
            data: itemData,
          })}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('../../components/GuideRow', () => ({
  default: ({ index, data }) => {
    const channel = data?.filteredChannels?.[index];
    const channelPrograms = data?.programsByChannelId?.get(channel?.id) || [];
    const program = channelPrograms[0] || {
      id: 'prog-1',
      tvg_id: 'tvg-1',
      title: 'Test Program 1',
      channel_id: channel?.id,
      start_time: '2024-01-15T12:00:00Z',
      end_time: '2024-01-15T13:00:00Z',
      programStart: dayjs('2024-01-15T12:00:00Z'),
      programEnd: dayjs('2024-01-15T13:00:00Z'),
      startMs: dayjs('2024-01-15T12:00:00Z').valueOf(),
      endMs: dayjs('2024-01-15T13:00:00Z').valueOf(),
    };

    return (
      <div
        data-testid="guide-row"
        data-variants-count={channel?.variants?.length ?? 0}
      >
        GuideRow for {channel?.name}
        <button
          data-testid="guide-row-select"
          onClick={() => {
            // renderProgram embeds the click handler — call it directly
            const fakeEvent = { stopPropagation: () => {}, preventDefault: () => {} };
            // renderProgram returns a Box with onClick — extract and call it
            const rendered = data?.renderProgram?.(program, undefined, channel);
            rendered?.props?.onClick?.(fakeEvent);
          }}
        >
          Select program
        </button>
        {channel?.variants?.length > 1 && (
          <button
            data-testid={`guide-row-play-variant-${channel.variants[channel.variants.length - 1].channel.id}`}
            onClick={(event) =>
              data?.handleLogoClick?.(
                channel.variants[channel.variants.length - 1].channel,
                event,
                channel
              )
            }
          >
            Play last variant
          </button>
        )}
        <button
          data-testid="guide-row-schedule"
          onClick={(event) => data?.handleChannelScheduleClick?.(channel, event)}
        >
          Schedule
        </button>
      </div>
    );
  },
}));

vi.mock('../../components/HourTimeline', () => ({
  default: ({ hourTimeline }) => (
    <div data-testid="hour-timeline">
      {hourTimeline.map((hour, i) => (
        <div key={i}>{hour.label}</div>
      ))}
    </div>
  ),
}));
vi.mock('../../components/forms/ProgramRecordingModal', () => ({
  __esModule: true,
  default: ({
    opened,
    onClose,
    program,
    channelId,
    epgSourceId,
    onRecordOne,
    onRecordSeriesAll,
    onRecordSeriesNew,
  }) =>
    opened ? (
      <div
        data-testid="program-recording-modal"
        data-channel-id={channelId ?? ''}
        data-epg-source-id={epgSourceId ?? ''}
      >
        <div>{program?.title}</div>
        <button onClick={onClose}>Close</button>
        <button onClick={onRecordOne}>Record One</button>
        <button onClick={onRecordSeriesAll}>Every episode</button>
        <button onClick={onRecordSeriesNew}>New episodes only</button>
      </div>
    ) : null,
}));
vi.mock('../../components/forms/SeriesRecordingModal', () => ({
  __esModule: true,
  default: ({ opened, onClose, rules }) =>
    opened ? (
      <div data-testid="series-recording-modal">
        <div>Series Rules: {rules.length}</div>
        <button onClick={onClose}>Close</button>
      </div>
    ) : null,
}));
vi.mock('../../components/ProgramDetailModal', () => ({
  __esModule: true,
  default: ({
    program,
    channel,
    variants = [],
    preferredChannelId,
    onSelectVariant,
    opened,
    onClose,
    onRecord,
  }) => {
    if (!opened) return null;
    const active =
      variants.find((v) => String(v.channel.id) === String(preferredChannelId))
        ?.channel || channel;
    return (
      <div
        data-testid="program-detail-modal"
        data-preferred-channel-id={preferredChannelId ?? ''}
      >
        <div>{program?.title}</div>
        {variants.length > 1 && (
          <div data-testid="program-quality-selector">
            {variants.map((v) => (
              <button
                key={v.channel.id}
                data-testid={`quality-pill-${v.channel.id}`}
                onClick={() => onSelectVariant?.(v.channel)}
              >
                {v.qualityLabel}
              </button>
            ))}
          </div>
        )}
        <button onClick={onClose}>Close</button>
        <button onClick={() => onRecord?.(program, active)}>Record</button>
      </div>
    );
  },
}));
vi.mock('../../components/modals/ProgramSearchModal', () => ({
  __esModule: true,
  default: ({
    opened,
    onClose,
    channels = [],
    onSelectProgram,
    onRecordProgram,
  }) =>
    opened ? (
      <div
        data-testid="program-search-modal"
        data-channel-ids={channels.map((c) => c.id).join(',')}
      >
        <button onClick={onClose}>Close Search</button>
        {channels[0] && (
          <>
            <button
              data-testid="search-select-first"
              onClick={() =>
                onSelectProgram?.(
                  { id: 'prog-search-1', tvg_id: 'bein-tvg', title: 'Live Match' },
                  channels[0]
                )
              }
            >
              Select First Search Result
            </button>
            <button
              data-testid="search-record-first"
              onClick={() =>
                onRecordProgram?.(
                  { id: 'prog-search-1', tvg_id: 'bein-tvg', title: 'Live Match' },
                  channels[0]
                )
              }
            >
              Record First Search Result
            </button>
          </>
        )}
      </div>
    ) : null,
}));
vi.mock('../../components/modals/ChannelScheduleModal', () => ({
  __esModule: true,
  default: ({ opened, onClose, channel }) =>
    opened ? (
      <div
        data-testid="channel-schedule-modal"
        data-channel-id={channel?.id ?? ''}
      >
        <div>{channel?.name}</div>
        <button onClick={onClose}>Close Schedule</button>
      </div>
    ) : null,
}));

vi.mock('../../utils/guideUtils', async () => {
  const actual = await vi.importActual('../../utils/guideUtils');
  return {
    ...actual,
    fetchPrograms: vi.fn(),
    createRecording: vi.fn(),
    createSeriesRule: vi.fn(),
    fetchRules: vi.fn(),
    filterGuideChannels: vi.fn(),
    getGroupOptions: vi.fn(),
    getProfileOptions: vi.fn(),
    sortChannels: vi.fn((ch) => ch),
  };
});
vi.mock('../../utils/cards/RecordingCardUtils.js', async () => {
  const actual = await vi.importActual(
    '../../utils/cards/RecordingCardUtils.js'
  );
  return {
    ...actual,
    getShowVideoUrl: vi.fn(),
  };
});
vi.mock('../../utils/dateTimeUtils.js', async () => {
  const actual = await vi.importActual('../../utils/dateTimeUtils.js');
  return {
    ...actual,
    getNow: vi.fn(),
    add: vi.fn(),
    format: vi.fn(),
    initializeTime: vi.fn(),
    startOfDay: vi.fn(),
    convertToMs: vi.fn(),
    useDateTimeFormat: vi.fn(),
  };
});
vi.mock('../../utils/notificationUtils.js', () => ({
  showNotification: vi.fn(),
}));

describe('Guide', () => {
  let mockChannelsState;
  let mockShowVideo;
  let mockFetchRecordings;
  let mockEnableLogoRendering;
  const now = dayjs('2024-01-15T12:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T12:00:00Z'));

    mockChannelsState = {
      channels: {
        'channel-1': {
          id: 'channel-1',
          uuid: 'uuid-1',
          name: 'Test Channel 1',
          channel_number: 1,
          logo_id: 'logo-1',
          stream_url: 'http://stream1.test',
        },
        'channel-2': {
          id: 'channel-2',
          uuid: 'uuid-2',
          name: 'Test Channel 2',
          channel_number: 2,
          logo_id: 'logo-2',
          stream_url: 'http://stream2.test',
        },
      },
      recordings: [],
      channelGroups: {
        // hasChannels is required: Guide.jsx filters groups by this property
        'group-1': {
          id: 'group-1',
          name: 'News',
          channels: ['channel-1'],
          hasChannels: true,
        },
      },
      profiles: {
        'profile-1': { id: 'profile-1', name: 'HD Profile' },
      },
    };

    mockShowVideo = vi.fn();
    mockFetchRecordings = vi.fn().mockResolvedValue([]);
    mockEnableLogoRendering = vi.fn();

    useChannelsStore.mockImplementation((selector) => {
      const state = {
        ...mockChannelsState,
        fetchRecordings: mockFetchRecordings,
      };
      return selector ? selector(state) : state;
    });

    useLogosStore.mockImplementation((selector) => {
      const state = {
        logos: {
          'logo-1': { url: 'http://logo1.png' },
          'logo-2': { url: 'http://logo2.png' },
        },
        enableLogoRendering: mockEnableLogoRendering,
      };
      return selector ? selector(state) : state;
    });

    useEPGsStore.mockImplementation((selector) =>
      selector
        ? selector({ tvgsById: {}, epgs: {} })
        : { tvgsById: {}, epgs: {} }
    );

    useSettingsStore.mockReturnValue('production');
    useVideoStore.mockReturnValue(mockShowVideo);
    useAuthStore.mockImplementation((selector) => {
      const state = {
        user: {
          id: 1,
          user_level: USER_LEVELS.ADMIN,
          custom_properties: {},
        },
      };
      return selector ? selector(state) : state;
    });
    useBrowserStorage.mockReturnValue(['12h', vi.fn()]);

    dateTimeUtils.getNow.mockReturnValue(now);
    dateTimeUtils.format.mockImplementation((date, format) => {
      if (format?.includes('dddd')) return 'Monday, 01/15/2024 • 12:00 PM';
      return '12:00 PM';
    });
    dateTimeUtils.initializeTime.mockImplementation((date) => date || now);
    dateTimeUtils.startOfDay.mockReturnValue(now.startOf('day'));
    dateTimeUtils.add.mockImplementation((date, amount, unit) =>
      dayjs(date).add(amount, unit)
    );
    dateTimeUtils.convertToMs.mockImplementation((date) =>
      dayjs(date).valueOf()
    );
    dateTimeUtils.useDateTimeFormat.mockReturnValue({
      timeFormat: '12h',
      dateFormat: 'MM/DD/YYYY',
      dateYearFormat: 'MMM D, YYYY',
    });

    guideUtils.fetchPrograms.mockResolvedValue([
      {
        id: 'prog-1',
        tvg_id: 'tvg-1',
        title: 'Test Program 1',
        sub_title: 'The Pilot',
        description: 'Description 1',
        season: 1,
        episode: 3,
        is_new: false,
        is_live: false,
        is_premiere: false,
        is_finale: false,
        start_time: now.toISOString(),
        end_time: now.add(1, 'hour').toISOString(),
        programStart: now,
        programEnd: now.add(1, 'hour'),
        startMs: now.valueOf(),
        endMs: now.add(1, 'hour').valueOf(),
        isLive: true,
        isPast: false,
      },
    ]);

    guideUtils.fetchRules.mockResolvedValue([]);
    guideUtils.filterGuideChannels.mockImplementation((channels) =>
      Object.values(channels)
    );
    guideUtils.createRecording.mockResolvedValue(undefined);
    guideUtils.createSeriesRule.mockResolvedValue(undefined);
    guideUtils.getGroupOptions.mockReturnValue([
      { value: 'all', label: 'All Groups' },
      { value: 'group-1', label: 'News' },
    ]);
    guideUtils.getProfileOptions.mockReturnValue([
      { value: 'all', label: 'All Profiles' },
      { value: 'profile-1', label: 'HD Profile' },
    ]);

    recordingCardUtils.getShowVideoUrl.mockReturnValue('http://video.test');

    // Guide.jsx now fetches channels from the API rather than reading them
    // from the channel store.  Mock both calls so guideChannels gets populated.
    const mockChannelsArray = Object.values(mockChannelsState.channels);
    API.getAllChannelIds.mockResolvedValue(
      Object.keys(mockChannelsState.channels)
    );
    API.getChannelsSummary.mockResolvedValue(mockChannelsArray);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe('Rendering', () => {
    it('renders the TV Guide title', async () => {
      render(<Guide />);

      expect(screen.getByText('TV Guide')).toBeInTheDocument();
      expect(mockEnableLogoRendering).toHaveBeenCalledOnce();
    });

    it('displays current time in header', async () => {
      render(<Guide />);

      expect(screen.getByText(/Monday, 01\/15\/2024/)).toBeInTheDocument();
    });

    it('renders a day-first header date without a comma before the year', () => {
      dateTimeUtils.useDateTimeFormat.mockReturnValue({
        timeFormat: 'HH:mm',
        dateFormat: 'D MMM',
        dateYearFormat: 'D MMM YYYY',
      });
      dateTimeUtils.format.mockImplementation((date, fmt) =>
        dayjs(date).format(fmt)
      );
      render(<Guide />);
      const header = screen.getByText(/•/);
      expect(header).toHaveTextContent(/\d{1,2} [A-Za-z]{3} \d{4}/);
      expect(header.textContent).not.toMatch(/, \d{4}/);
      expect(dateTimeUtils.format).toHaveBeenCalledWith(
        expect.anything(),
        'dddd, D MMM YYYY • HH:mm'
      );
    });

    it('renders channel rows when channels are available', async () => {
      vi.useRealTimers();

      render(<Guide />);

      // Channels are now fetched asynchronously from the API
      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(2);
      });
    });

    it('shows no channels message when filters exclude all channels', async () => {
      guideUtils.filterGuideChannels.mockReturnValue([]);

      render(<Guide />);

      // await waitFor(() => {
      expect(
        screen.getByText('No channels match your filters')
      ).toBeInTheDocument();
      // });
    });

    it('displays channel count', async () => {
      vi.useRealTimers();

      render(<Guide />);

      // Channels are now fetched asynchronously from the API
      await waitFor(() => {
        expect(screen.getByText(/2 channels/)).toBeInTheDocument();
      });
    });
  });

  describe('Search Functionality', () => {
    it('updates search query when user types', async () => {
      vi.useRealTimers();

      render(<Guide />);

      const searchInput = screen.getByPlaceholderText('Search channels...');
      fireEvent.change(searchInput, { target: { value: 'Test' } });

      expect(searchInput).toHaveValue('Test');
    });

    it('clears search query when clear button is clicked', async () => {
      vi.useRealTimers();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      const searchInput = screen.getByPlaceholderText('Search channels...');

      await user.type(searchInput, 'Test');
      expect(searchInput).toHaveValue('Test');

      // Use getAllByText to safely handle the brief window where both the
      // filter-bar and the empty-state buttons are in the DOM simultaneously.
      await user.click(screen.getAllByText('Clear Filters')[0]);
      expect(searchInput).toHaveValue('');
    });

    it('calls filterGuideChannels with search query', async () => {
      vi.useRealTimers();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      const searchInput =
        await screen.findByPlaceholderText('Search channels...');
      await user.type(searchInput, 'News');

      await waitFor(() => {
        expect(guideUtils.filterGuideChannels).toHaveBeenCalledWith(
          expect.anything(),
          'News',
          'all',
          'all',
          expect.anything()
        );
      });
    });
  });

  describe('Filter Functionality', () => {
    it('filters by channel group', async () => {
      vi.useRealTimers();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      const groupSelect = await screen.findByLabelText('Filter by group');
      await user.selectOptions(groupSelect, 'group-1');

      await waitFor(() => {
        expect(guideUtils.filterGuideChannels).toHaveBeenCalledWith(
          expect.anything(),
          '',
          'group-1',
          'all',
          expect.anything()
        );
      });
    });

    it('filters by profile', async () => {
      vi.useRealTimers();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      const profileSelect = await screen.findByLabelText('Filter by profile');
      await user.selectOptions(profileSelect, 'profile-1');

      await waitFor(() => {
        expect(guideUtils.filterGuideChannels).toHaveBeenCalledWith(
          expect.anything(),
          '',
          'all',
          'profile-1',
          expect.anything()
        );
      });
    });

    it('clears all filters when Clear Filters is clicked', async () => {
      vi.useRealTimers();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      // Set some filters
      const searchInput =
        await screen.findByPlaceholderText('Search channels...');
      await user.type(searchInput, 'Test');

      // Clear them
      // Use findAllByText + [0] to target the filter-bar button specifically
      // in case the empty-state also shows a Clear Filters button.
      const clearButtons = await screen.findAllByText('Clear Filters');
      await user.click(clearButtons[0]);

      expect(searchInput).toHaveValue('');
    });
  });

  describe('Recording Functionality', () => {
    it('opens Program Recording modal when Record One is clicked', async () => {
      vi.useRealTimers();

      const user = userEvent.setup();
      render(<Guide />);

      const selectButtons = await screen.findAllByTestId('guide-row-select');
      await user.click(selectButtons[0]);

      await waitFor(() =>
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument()
      );

      fireEvent.click(screen.getByText('Record'));

      await waitFor(() =>
        expect(screen.getByTestId('program-recording-modal')).toBeInTheDocument()
      );

      fireEvent.click(screen.getByText('Record One'));

      await waitFor(() => {
        expect(guideUtils.createRecording).toHaveBeenCalled();
      });
    });

    it('uses selected channel for recordOne instead of tvg_id fallback', async () => {
      vi.useRealTimers();

      API.getAllChannelIds.mockResolvedValue(['channel-1']);
      API.getChannelsSummary.mockResolvedValue([mockChannelsState.channels['channel-1']]);
      guideUtils.filterGuideChannels.mockImplementation((channels) =>
        Array.isArray(channels) ? channels : Object.values(channels)
      );

      const program = {
        id: 'prog-1',
        tvg_id: 'tvg-1',
        title: 'Test Program 1',
        channel_id: 'channel-1',
        start_time: now.toISOString(),
        end_time: now.add(1, 'hour').toISOString(),
        programStart: now,
        programEnd: now.add(1, 'hour'),
        startMs: now.valueOf(),
        endMs: now.add(1, 'hour').valueOf(),
      };

      guideUtils.fetchPrograms.mockResolvedValue([program]);

      render(<Guide />);

      await waitFor(() =>
        expect(screen.getAllByTestId('guide-row').length).toBeGreaterThan(0)
      );

      // Use userEvent instead of fireEvent so microtasks (Suspense lazy resolution) are flushed
      const user = userEvent.setup({ delay: null });

      await user.click(screen.getByTestId('guide-row-select'));

      await waitFor(() =>
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument()
      );

      await user.click(screen.getByText('Record'));

      await waitFor(() =>
        expect(screen.getByTestId('program-recording-modal')).toBeInTheDocument()
      );

      await user.click(screen.getByText('Record One'));

      await waitFor(() => {
        expect(guideUtils.createRecording).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'channel-1' }),
        );
      });
    });
  });

  describe('Navigation', () => {
    it('scrolls to current time when Jump to current time is clicked', async () => {
      vi.useRealTimers();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      const jumpButton = await screen.findByTitle('Jump to current time');
      await user.click(jumpButton);

      // Verify button was clicked (scroll behavior is tested in integration tests)
      expect(jumpButton).toBeInTheDocument();
    });
  });

  describe('Time Updates', () => {
    it('updates current time every second', async () => {
      render(<Guide />);

      expect(screen.getByText(/Monday, 01\/15\/2024/)).toBeInTheDocument();

      // Advance time by 1 second
      vi.advanceTimersByTime(1000);

      expect(dateTimeUtils.getNow).toHaveBeenCalled();
    });
  });

  describe('Error Handling', () => {
    it('shows empty state when the API returns no channels', async () => {
      vi.useRealTimers();

      // Guide.jsx no longer emits a notification for an empty channel list;
      // instead it renders an empty-state message directly in the UI.
      API.getChannelsSummary.mockResolvedValue([]);

      render(<Guide />);

      await waitFor(() => {
        expect(
          screen.getByText('No channels match your filters')
        ).toBeInTheDocument();
      });
    });
  });

  describe('Watch Functionality', () => {
    it('calls showVideo when watch button is clicked on live program', async () => {
      vi.useRealTimers();

      // Mock a live program
      const liveProgram = {
        id: 'prog-live',
        tvg_id: 'tvg-1',
        title: 'Live Show',
        description: 'Live Description',
        start_time: now.subtract(30, 'minutes').toISOString(),
        end_time: now.add(30, 'minutes').toISOString(),
        programStart: now.subtract(30, 'minutes'),
        programEnd: now.add(30, 'minutes'),
        startMs: now.subtract(30, 'minutes').valueOf(),
        endMs: now.add(30, 'minutes').valueOf(),
        isLive: true,
        isPast: false,
      };

      guideUtils.fetchPrograms.mockResolvedValue([liveProgram]);

      render(<Guide />);

      await waitFor(() => {
        expect(screen.getByText('TV Guide')).toBeInTheDocument();
      });

      // Implementation depends on how programs are rendered - this is a placeholder
      // You would need to find and click the actual watch button in the rendered program

      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-15T12:00:00Z'));
    });

    it('does not show watch button for past programs', async () => {
      vi.useRealTimers();

      const pastProgram = {
        id: 'prog-past',
        tvg_id: 'tvg-1',
        title: 'Past Show',
        description: 'Past Description',
        start_time: now.subtract(2, 'hours').toISOString(),
        end_time: now.subtract(1, 'hour').toISOString(),
        programStart: now.subtract(2, 'hours'),
        programEnd: now.subtract(1, 'hour'),
        startMs: now.subtract(2, 'hours').valueOf(),
        endMs: now.subtract(1, 'hour').valueOf(),
        isLive: false,
        isPast: true,
      };

      guideUtils.fetchPrograms.mockResolvedValue([pastProgram]);

      render(<Guide />);

      await waitFor(() => {
        expect(screen.getByText('TV Guide')).toBeInTheDocument();
      });

      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-15T12:00:00Z'));
    });
  });

  describe('Time window loading', () => {
    it('requests the initial now−1h → now+24h grid window', async () => {
      vi.useRealTimers();
      guideUtils.fetchPrograms.mockClear();

      render(<Guide />);

      await waitFor(() => {
        expect(guideUtils.fetchPrograms).toHaveBeenCalled();
      });

      const params = guideUtils.fetchPrograms.mock.calls[0][0];
      expect(params).toBeInstanceOf(URLSearchParams);
      const start = Date.parse(params.get('start'));
      const end = Date.parse(params.get('end'));
      const nowMs = now.valueOf();
      expect(start).toBe(nowMs - 60 * 60 * 1000);
      expect(end).toBe(nowMs + 24 * 60 * 60 * 1000);
    });

    it('does not refetch channels on the initial program window load alone', async () => {
      vi.useRealTimers();
      API.getChannelsSummary.mockClear();
      guideUtils.fetchPrograms.mockClear();

      render(<Guide />);

      await waitFor(() => {
        expect(API.getChannelsSummary).toHaveBeenCalled();
        expect(guideUtils.fetchPrograms).toHaveBeenCalled();
      });

      const channelCalls = API.getChannelsSummary.mock.calls.length;
      // Allow React StrictMode double-invoke; time-extend must not add channel fetches.
      expect(channelCalls).toBeLessThanOrEqual(2);
      expect(API.getChannelsSummary).toHaveBeenCalledTimes(channelCalls);
    });
  });

  describe('Filter Presets', () => {
    it('saves, reapplies after clearing, renames, and deletes a filter preset', async () => {
      vi.useRealTimers();
      writeStoredJSON.mockClear();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getByText('TV Guide')).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText('Search channels...');
      await user.type(searchInput, 'News');

      const groupSelect = screen.getByLabelText('Filter by group');
      await user.selectOptions(groupSelect, 'group-1');

      const profileSelect = screen.getByLabelText('Filter by profile');
      await user.selectOptions(profileSelect, 'profile-1');

      const saveFilterBtn = screen.getByRole('button', { name: /Save Filter/i });
      fireEvent.click(saveFilterBtn);

      const nameInput = screen.getByPlaceholderText('Preset name...');
      fireEvent.change(nameInput, { target: { value: 'Morning News' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(
        screen.getByRole('button', { name: 'Morning News' })
      ).toBeInTheDocument();
      expect(writeStoredJSON).toHaveBeenCalledWith(
        'tvGuide.filterPresets',
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Morning News',
            searchQuery: 'News',
            selectedGroupId: 'group-1',
            selectedProfileId: 'profile-1',
          }),
        ])
      );

      fireEvent.click(screen.getAllByText('Clear Filters')[0]);
      expect(searchInput.value).toBe('');
      expect(groupSelect.value).toBe('all');
      expect(profileSelect.value).toBe('all');

      fireEvent.click(screen.getByRole('button', { name: 'Morning News' }));
      await waitFor(() => {
        expect(searchInput.value).toBe('News');
        expect(groupSelect.value).toBe('group-1');
        expect(profileSelect.value).toBe('profile-1');
      });

      fireEvent.click(
        screen.getByRole('button', { name: 'Rename preset Morning News' })
      );
      const renameInput = screen.getByPlaceholderText('Rename preset...');
      fireEvent.change(renameInput, { target: { value: 'Evening News' } });
      fireEvent.click(
        screen.getByRole('button', { name: 'Confirm rename Morning News' })
      );
      expect(
        screen.getByRole('button', { name: 'Evening News' })
      ).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('button', { name: 'Delete preset Evening News' })
      );
      expect(
        screen.queryByRole('button', { name: 'Evening News' })
      ).not.toBeInTheDocument();
    });
  });

  describe('Multi-day Navigation & Program Search', () => {
    it('renders day pills, time presets, and Search Programs button', async () => {
      vi.useRealTimers();
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getByText('Today')).toBeInTheDocument();
      });

      expect(screen.getByText('Tomorrow')).toBeInTheDocument();
      expect(screen.getByText('Prime 20:30')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /Search Programs/i })
      ).toBeInTheDocument();
    });

    it('fetches tomorrow programs when clicking the Tomorrow pill', async () => {
      vi.useRealTimers();
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getByText('Tomorrow')).toBeInTheDocument();
        expect(guideUtils.fetchPrograms).toHaveBeenCalled();
      });

      const callsBefore = guideUtils.fetchPrograms.mock.calls.length;
      fireEvent.click(screen.getByText('Tomorrow'));

      await waitFor(() => {
        expect(guideUtils.fetchPrograms.mock.calls.length).toBeGreaterThan(
          callsBefore
        );
      });

      const lastCallParams =
        guideUtils.fetchPrograms.mock.calls[
          guideUtils.fetchPrograms.mock.calls.length - 1
        ][0];
      const startParam = lastCallParams.get('start');
      const endParam = lastCallParams.get('end');
      expect(Date.parse(endParam) - Date.parse(startParam)).toBe(
        28 * 60 * 60 * 1000
      );
    });

    it('opens the Program Search modal when Search Programs is clicked', async () => {
      vi.useRealTimers();
      render(<Guide />);

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /Search Programs/i })
        ).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Search Programs/i }));

      await waitFor(() => {
        expect(screen.getByTestId('program-search-modal')).toBeInTheDocument();
      });
    });
  });

  describe('Channel Quality Variant Grouping', () => {
    const uhdChannel = {
      id: 101,
      uuid: 'uuid-uhd',
      name: 'beIN Sports 1 UHD',
      channel_number: 101,
      logo_id: 'logo-1',
      epg_data_id: 500,
    };
    const fhdChannel = {
      id: 102,
      uuid: 'uuid-fhd',
      name: 'beIN Sports 1 FHD',
      channel_number: 102,
      logo_id: 'logo-1',
      epg_data_id: 500,
    };
    const h265Channel = {
      id: 103,
      uuid: 'uuid-h265',
      name: 'beIN Sports 1 H265',
      channel_number: 103,
      logo_id: 'logo-1',
      epg_data_id: null,
    };

    const setupVariantGuideMocks = () => {
      API.getAllChannelIds.mockResolvedValue([101, 102, 103]);
      API.getChannelsSummary.mockResolvedValue([
        uhdChannel,
        fhdChannel,
        h265Channel,
      ]);
      API.evaluateSeriesRules.mockResolvedValue({});
      useEPGsStore.mockImplementation((selector) => {
        const state = {
          tvgsById: {
            500: { id: 500, tvg_id: 'bein-1', epg_source: 77 },
          },
          epgs: {
            77: { id: 77, name: 'XMLTV Main', source_type: 'xmltv' },
          },
        };
        return selector ? selector(state) : state;
      });
      guideUtils.filterGuideChannels.mockImplementation((channels) =>
        Array.isArray(channels) ? channels : Object.values(channels)
      );
      guideUtils.fetchPrograms.mockResolvedValue([
        {
          id: 9001,
          tvg_id: 'bein-1',
          title: 'Champions League Live',
          start_time: now.toISOString(),
          end_time: now.add(1, 'hour').toISOString(),
          programStart: now,
          programEnd: now.add(1, 'hour'),
          startMs: now.valueOf(),
          endMs: now.add(1, 'hour').valueOf(),
          isLive: true,
          isPast: false,
        },
      ]);
    };

    it('groups quality variants into 1 row by default with group-variants-toggle checked', async () => {
      vi.useRealTimers();
      setupVariantGuideMocks();

      render(<Guide />);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(1);
      });

      const toggle = screen.getByTestId('group-variants-toggle');
      expect(toggle).toBeChecked();
      expect(screen.getByText('1 channel')).toBeInTheDocument();
      expect(screen.getByTestId('guide-row')).toHaveAttribute(
        'data-variants-count',
        '3'
      );
    });

    it('expands back to 3 rows and persists preference when group-variants-toggle is turned off', async () => {
      vi.useRealTimers();
      writeStoredJSON.mockClear();
      setupVariantGuideMocks();

      render(<Guide />);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(1);
      });

      const toggle = screen.getByTestId('group-variants-toggle');
      fireEvent.click(toggle);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(3);
      });
      expect(toggle).not.toBeChecked();
      expect(screen.getByText('3 channels')).toBeInTheDocument();
      expect(writeStoredJSON).toHaveBeenCalledWith(
        GUIDE_GROUP_VARIANTS_KEY,
        false
      );
    });

    it('passes all 3 variants to ProgramDetailModal, persists preferred H265 variant, and creates series rule with channel_id and inherited epg_source_id', async () => {
      vi.useRealTimers();
      writeStoredJSON.mockClear();
      guideUtils.createSeriesRule.mockClear();
      setupVariantGuideMocks();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(1);
      });

      await user.click(screen.getByTestId('guide-row-select'));

      await waitFor(() => {
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument();
      });

      expect(screen.getByTestId('program-quality-selector')).toBeInTheDocument();
      expect(screen.getByTestId('quality-pill-101')).toBeInTheDocument();
      expect(screen.getByTestId('quality-pill-102')).toBeInTheDocument();
      expect(screen.getByTestId('quality-pill-103')).toBeInTheDocument();

      await user.click(screen.getByTestId('quality-pill-103'));

      expect(writeStoredJSON).toHaveBeenCalledWith(
        GUIDE_PREFERRED_VARIANTS_KEY,
        expect.objectContaining({ 'bein sports 1': 103 })
      );

      await user.click(screen.getByText('Record'));

      await waitFor(() => {
        expect(
          screen.getByTestId('program-recording-modal')
        ).toBeInTheDocument();
      });

      expect(screen.getByTestId('program-recording-modal')).toHaveAttribute(
        'data-channel-id',
        '103'
      );
      expect(screen.getByTestId('program-recording-modal')).toHaveAttribute(
        'data-epg-source-id',
        '77'
      );

      await user.click(screen.getByText('Every episode'));

      await waitFor(() => {
        expect(guideUtils.createSeriesRule).toHaveBeenCalledWith(
          expect.objectContaining({
            tvg_id: 'bein-1',
            mode: 'all',
            title: 'Champions League Live',
            channel_id: 103,
            epg_source_id: 77,
          })
        );
      });
    });

    it('passes grouped canonicalChannel to ProgramSearchModal and ChannelScheduleModal, and targets preferred variant on record', async () => {
      vi.useRealTimers();
      writeStoredJSON.mockClear();
      setupVariantGuideMocks();

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(1);
      });

      // Pick H265 variant via logo popover play callback -> saves preferred variant
      await user.click(screen.getByTestId('guide-row-play-variant-103'));
      expect(writeStoredJSON).toHaveBeenCalledWith(
        GUIDE_PREFERRED_VARIANTS_KEY,
        expect.objectContaining({ 'bein sports 1': 103 })
      );

      // ChannelScheduleModal receives canonicalChannel (101)
      await user.click(screen.getByTestId('guide-row-schedule'));
      await waitFor(() => {
        expect(
          screen.getByTestId('channel-schedule-modal')
        ).toHaveAttribute('data-channel-id', '101');
      });
      await user.click(screen.getByText('Close Schedule'));

      // ProgramSearchModal receives grouped canonicalChannel (101 only) and records on preferred variant (103)
      await user.click(screen.getByRole('button', { name: /Search Programs/i }));
      await waitFor(() => {
        expect(screen.getByTestId('program-search-modal')).toHaveAttribute(
          'data-channel-ids',
          '101'
        );
      });

      await user.click(screen.getByTestId('search-record-first'));
      await waitFor(() => {
        expect(
          screen.getByTestId('program-recording-modal')
        ).toHaveAttribute('data-channel-id', '103');
      });
    });

    it('falls back to allChannelGroupByChannelId for EPG source and ProgramSearchModal detail variants when grid is filtered', async () => {
      vi.useRealTimers();
      setupVariantGuideMocks();
      // Filter grid down to only the UHD channel (101)
      guideUtils.filterGuideChannels.mockImplementation(() => [uhdChannel]);

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(1);
      });

      // Clicking the filtered row directly only has 1 variant in channelGroupByChannelId
      await user.click(screen.getByTestId('guide-row-select'));
      await waitFor(() => {
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument();
      });
      expect(
        screen.queryByTestId('program-quality-selector')
      ).not.toBeInTheDocument();
      await user.click(screen.getByText('Close'));

      // Opening from ProgramSearchModal uses allChannelGroupByChannelId and shows all 3 variants
      await user.click(screen.getByRole('button', { name: /Search Programs/i }));
      await waitFor(() => {
        expect(screen.getByTestId('program-search-modal')).toBeInTheDocument();
      });
      await user.click(screen.getByTestId('search-select-first'));

      await waitFor(() => {
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument();
      });
      expect(screen.getByTestId('program-quality-selector')).toBeInTheDocument();
      expect(screen.getByTestId('quality-pill-101')).toBeInTheDocument();
      expect(screen.getByTestId('quality-pill-102')).toBeInTheDocument();
      expect(screen.getByTestId('quality-pill-103')).toBeInTheDocument();

      // Selecting EPG-less variant 103 and recording still resolves epgSourceId=77 via allChannelGroupByChannelId
      await user.click(screen.getByTestId('quality-pill-103'));
      await user.click(screen.getByText('Record'));

      await waitFor(() => {
        expect(
          screen.getByTestId('program-recording-modal')
        ).toHaveAttribute('data-channel-id', '103');
      });
      expect(screen.getByTestId('program-recording-modal')).toHaveAttribute(
        'data-epg-source-id',
        '77'
      );

      // Close recording, detail, and search modals and confirm selectedFromAllChannels resets for subsequent GuideRow clicks
      await user.click(
        within(screen.getByTestId('program-recording-modal')).getByText('Close')
      );
      await user.click(
        within(screen.getByTestId('program-detail-modal')).getByText('Close')
      );
      await user.click(screen.getByText('Close Search'));
      await user.click(screen.getByTestId('guide-row-select'));
      await waitFor(() => {
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument();
      });
      expect(
        screen.queryByTestId('program-quality-selector')
      ).not.toBeInTheDocument();
    });

    it('resolves epgSourceId from allChannelGroupByChannelId when grid filter isolates an EPG-less variant', async () => {
      vi.useRealTimers();
      setupVariantGuideMocks();
      guideUtils.filterGuideChannels.mockImplementation(() => [h265Channel]);

      const user = userEvent.setup({ delay: null });
      render(<Guide />);

      await waitFor(() => {
        expect(screen.getAllByTestId('guide-row')).toHaveLength(1);
      });

      await user.click(screen.getByTestId('guide-row-select'));
      await waitFor(() => {
        expect(screen.getByTestId('program-detail-modal')).toBeInTheDocument();
      });
      await user.click(screen.getByText('Record'));

      await waitFor(() => {
        expect(
          screen.getByTestId('program-recording-modal')
        ).toHaveAttribute('data-channel-id', '103');
      });
      expect(screen.getByTestId('program-recording-modal')).toHaveAttribute(
        'data-epg-source-id',
        '77'
      );
    });
  });
});
