import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import ProgramDetailModal from '../ProgramDetailModal';
import API from '../../api';
import useVideoStore from '../../store/useVideoStore';
import useSettingsStore from '../../store/settings';
import { getShowVideoUrl } from '../../utils/cards/RecordingCardUtils.js';

vi.mock('../../api');
vi.mock('../../store/useVideoStore');
vi.mock('../../store/settings');
vi.mock('../../utils/cards/RecordingCardUtils.js', () => ({
  getShowVideoUrl: vi.fn(() => 'http://video.test'),
}));

vi.mock('../../images/logo.png', () => ({
  default: 'default-logo.png',
}));

vi.mock('../../utils/dateTimeUtils.js', () => ({
  format: vi.fn(() => '12:00 PM'),
  initializeTime: vi.fn((v) => v),
  diff: vi.fn(() => 60),
  useDateTimeFormat: vi.fn(() => ({ timeFormat: 'h:mm A' })),
}));

vi.mock('../../utils/guideUtils', () => ({
  formatSeasonEpisode: vi.fn((s, e) => {
    if (s != null && e != null)
      return `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
    if (s != null) return `S${String(s).padStart(2, '0')}`;
    if (e != null) return `E${String(e).padStart(2, '0')}`;
    return null;
  }),
}));

const MANTINE_ONLY_PROPS = new Set([
  'leftSection',
  'variant',
  'color',
  'size',
  'gap',
  'wrap',
  'justify',
]);

const pickDomProps = (props) =>
  Object.fromEntries(
    Object.entries(props).filter(([k]) => !MANTINE_ONLY_PROPS.has(k))
  );

vi.mock('@mantine/core', async () => {
  const actual = await vi.importActual('@mantine/core');
  return {
    ...actual,
    Modal: ({ children, opened, onClose, title }) =>
      opened ? (
        <div data-testid="modal">
          <div data-testid="modal-title">{title}</div>
          <button data-testid="modal-close" onClick={onClose}>
            Close
          </button>
          {children}
        </div>
      ) : null,
    Stack: ({ children, ...props }) => (
      <div {...pickDomProps(props)}>{children}</div>
    ),
    Flex: ({ children }) => <div>{children}</div>,
    Group: ({ children, ...props }) => (
      <div {...pickDomProps(props)}>{children}</div>
    ),
    Text: ({ children }) => <span>{children}</span>,
    Title: ({ children }) => <h3>{children}</h3>,
    Tooltip: ({ children }) => children,
    Badge: ({ children, component, href }) =>
      component === 'a' ? (
        <a href={href}>{children}</a>
      ) : (
        <span>{children}</span>
      ),
    Button: ({ children, onClick, ...props }) => (
      <button onClick={onClick} {...pickDomProps(props)}>
        {children}
      </button>
    ),
    Image: ({ src }) => <img src={src} alt="" />,
    Divider: () => <hr />,
    Loader: () => <div data-testid="loader">Loading...</div>,
  };
});

describe('ProgramDetailModal', () => {
  const baseProgram = {
    id: 1,
    title: 'Breaking Bad',
    sub_title: 'Pilot',
    description: 'A chemistry teacher turns to crime.',
    season: 1,
    episode: 1,
    start_time: '2024-01-15T20:00:00Z',
    end_time: '2024-01-15T21:00:00Z',
    startMs: 1705348800000,
    endMs: 1705352400000,
    is_live: false,
    is_new: true,
    is_premiere: true,
    is_finale: false,
    isLive: true,
    isPast: false,
  };

  const baseChannel = {
    id: 'ch-1',
    name: 'AMC',
    channel_number: 4,
    logo: { url: 'http://logo.test/amc.png' },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useVideoStore.mockImplementation((selector) =>
      selector({ showVideo: vi.fn() })
    );
    useSettingsStore.mockImplementation((selector) => {
      const state = {
        environment: { env_mode: 'production' },
      };
      return selector ? selector(state) : state;
    });
    API.getProgramDetail = vi.fn().mockResolvedValue(null);
  });

  it('renders nothing when program is null', () => {
    const { container } = render(
      <ProgramDetailModal
        program={null}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('renders modal with program title', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('modal')).toBeInTheDocument();
    expect(screen.getByTestId('modal-title')).toHaveTextContent('4 - AMC');
    expect(screen.getByText('Breaking Bad')).toBeInTheDocument();
  });

  it('displays subtitle when present', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Pilot')).toBeInTheDocument();
  });

  it('displays season/episode badge', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('S01E01')).toBeInTheDocument();
  });

  it('displays NEW badge when program is new', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('NEW')).toBeInTheDocument();
  });

  it('displays PREMIERE badge when program is premiere', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('PREMIERE')).toBeInTheDocument();
  });

  it('displays description', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(
      screen.getByText('A chemistry teacher turns to crime.')
    ).toBeInTheDocument();
  });

  it('shows Record button for non-past programs', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
        onRecord={vi.fn()}
      />
    );

    expect(screen.getByText('Record')).toBeInTheDocument();
  });

  it('hides Record button when onRecord is not provided', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByText('Record')).not.toBeInTheDocument();
  });

  it('hides Record button for past programs', async () => {
    const pastProgram = { ...baseProgram, isPast: true, isLive: false };
    render(
      <ProgramDetailModal
        program={pastProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
        onRecord={vi.fn()}
      />
    );

    expect(screen.queryByText('Record')).not.toBeInTheDocument();
  });

  it('shows Watch Live button for live programs', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Watch Live')).toBeInTheDocument();
  });

  it('hides Watch Live button for non-live programs', async () => {
    const futureProgram = { ...baseProgram, isLive: false };
    render(
      <ProgramDetailModal
        program={futureProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByText('Watch Live')).not.toBeInTheDocument();
  });

  it('calls onClose when modal close is triggered', async () => {
    const onClose = vi.fn();
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={onClose}
      />
    );

    fireEvent.click(screen.getByTestId('modal-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onRecord when Record button is clicked', async () => {
    const onRecord = vi.fn();
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
        onRecord={onRecord}
      />
    );

    fireEvent.click(screen.getByText('Record'));
    expect(onRecord).toHaveBeenCalledWith(baseProgram, baseChannel);
  });

  it('fetches program detail on open', async () => {
    API.getProgramDetail.mockResolvedValue({
      description: 'Enriched description',
      categories: ['Drama'],
    });

    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(API.getProgramDetail).toHaveBeenCalledWith(1);
    });
  });

  it('skips detail fetch for dummy programs with string IDs', async () => {
    const dummyProgram = {
      ...baseProgram,
      id: 'dummy-uuid-1234',
    };

    render(
      <ProgramDetailModal
        program={dummyProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(API.getProgramDetail).not.toHaveBeenCalled();
  });

  it('renders with minimal data (title + time only)', async () => {
    const minimalProgram = {
      id: 2,
      title: 'Sports Event',
      start_time: '2024-01-15T18:00:00Z',
      end_time: '2024-01-15T20:00:00Z',
      startMs: 1705341600000,
      endMs: 1705348800000,
      isLive: false,
      isPast: false,
    };

    render(
      <ProgramDetailModal
        program={minimalProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('modal-title')).toHaveTextContent('4 - AMC');
    expect(screen.getByText('Sports Event')).toBeInTheDocument();
  });

  it('displays enriched detail data after fetch', async () => {
    API.getProgramDetail.mockResolvedValue({
      description: 'Enriched description from API',
      categories: ['Drama', 'Crime'],
      credits: {
        actors: [{ name: 'Bryan Cranston', role: 'Walter White' }],
        directors: ['Vince Gilligan'],
      },
      imdb_id: 'tt0903747',
      tmdb_id: '1396',
    });

    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText('Enriched description from API')
      ).toBeInTheDocument();
    });

    expect(screen.getByText(/Bryan Cranston/)).toBeInTheDocument();
    expect(screen.getByText(/Vince Gilligan/)).toBeInTheDocument();
  });

  it('displays channel name and number', async () => {
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText(/4 - AMC/)).toBeInTheDocument();
  });

  it('displays channel name without number when not available', async () => {
    const channelNoNumber = { ...baseChannel, channel_number: null };
    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={channelNoNumber}
        opened={true}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('AMC')).toBeInTheDocument();
  });

  it('displays external links when IDs are available', async () => {
    API.getProgramDetail.mockResolvedValue({
      imdb_id: 'tt0903747',
      tmdb_id: '1396',
    });

    render(
      <ProgramDetailModal
        program={baseProgram}
        channel={baseChannel}
        opened={true}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      const imdbLink = screen.getByText(/IMDb/);
      expect(imdbLink).toBeInTheDocument();
      expect(imdbLink.closest('a')).toHaveAttribute(
        'href',
        'https://www.imdb.com/title/tt0903747'
      );
    });
  });

  describe('Quality variant selector', () => {
    const uhdChannel = {
      id: 101,
      name: 'beIN Sports 1 UHD',
      channel_number: 101,
    };
    const h265Channel = {
      id: 102,
      name: 'beIN Sports 1 H265',
      channel_number: 102,
    };
    const variants = [
      { channel: uhdChannel, qualityLabel: 'UHD', qualityRank: 5 },
      { channel: h265Channel, qualityLabel: 'H265', qualityRank: 3 },
    ];

    it('does not render quality selector when variants is omitted or has 1 entry', () => {
      const showVideoMock = vi.fn();
      useVideoStore.mockImplementation((selector) =>
        selector({ showVideo: showVideoMock })
      );
      const onRecord = vi.fn();

      const { rerender } = render(
        <ProgramDetailModal
          program={baseProgram}
          channel={baseChannel}
          opened={true}
          onClose={vi.fn()}
          onRecord={onRecord}
        />
      );

      expect(
        screen.queryByTestId('program-quality-selector')
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('modal-title')).toHaveTextContent('4 - AMC');

      rerender(
        <ProgramDetailModal
          program={baseProgram}
          channel={baseChannel}
          variants={[{ channel: baseChannel, qualityLabel: 'HD', qualityRank: 2 }]}
          opened={true}
          onClose={vi.fn()}
          onRecord={onRecord}
        />
      );

      expect(
        screen.queryByTestId('program-quality-selector')
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('modal-title')).toHaveTextContent('4 - AMC');

      fireEvent.click(screen.getByText('Watch Live'));
      expect(getShowVideoUrl).toHaveBeenCalledWith(baseChannel, 'production');
      expect(showVideoMock).toHaveBeenCalledWith('http://video.test', 'live', {
        name: 'AMC',
      });

      fireEvent.click(screen.getByText('Record'));
      expect(onRecord).toHaveBeenCalledWith(baseProgram, baseChannel);
    });

    it('renders quality pills, preselects preferredChannelId, and watches live with the active variant', () => {
      const showVideoMock = vi.fn();
      useVideoStore.mockImplementation((selector) =>
        selector({ showVideo: showVideoMock })
      );

      render(
        <ProgramDetailModal
          program={baseProgram}
          channel={uhdChannel}
          variants={variants}
          preferredChannelId={102}
          opened={true}
          onClose={vi.fn()}
          onRecord={vi.fn()}
        />
      );

      expect(
        screen.getByTestId('program-quality-selector')
      ).toBeInTheDocument();
      const uhdPill = screen.getByTestId('quality-pill-101');
      const h265Pill = screen.getByTestId('quality-pill-102');
      expect(uhdPill).toHaveTextContent('UHD');
      expect(uhdPill).toHaveAttribute('aria-pressed', 'false');
      expect(h265Pill).toHaveTextContent('H265');
      expect(h265Pill).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('modal-title')).toHaveTextContent(
        '102 - beIN Sports 1 H265'
      );

      fireEvent.click(screen.getByText('Watch Live'));
      expect(getShowVideoUrl).toHaveBeenCalledWith(h265Channel, 'production');
      expect(showVideoMock).toHaveBeenCalledWith('http://video.test', 'live', {
        name: 'beIN Sports 1 H265',
      });
    });

    it('updates title, invokes onSelectVariant, and passes selected variant to onRecord when clicking a pill', () => {
      const onSelectVariant = vi.fn();
      const onRecord = vi.fn();

      render(
        <ProgramDetailModal
          program={baseProgram}
          channel={h265Channel}
          variants={variants}
          preferredChannelId={102}
          onSelectVariant={onSelectVariant}
          opened={true}
          onClose={vi.fn()}
          onRecord={onRecord}
        />
      );

      fireEvent.click(screen.getByTestId('quality-pill-101'));

      expect(onSelectVariant).toHaveBeenCalledWith(uhdChannel);
      expect(screen.getByTestId('quality-pill-101')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      expect(screen.getByTestId('quality-pill-102')).toHaveAttribute(
        'aria-pressed',
        'false'
      );
      expect(screen.getByTestId('modal-title')).toHaveTextContent(
        '101 - beIN Sports 1 UHD'
      );

      fireEvent.click(screen.getByText('Record'));
      expect(onRecord).toHaveBeenCalledWith(baseProgram, uhdChannel);
    });

    it('displays Scheduled on <variantName> when recording is on a different variant', () => {
      render(
        <ProgramDetailModal
          program={baseProgram}
          channel={uhdChannel}
          variants={variants}
          preferredChannelId={102}
          recording={{ id: 42, channel: 101 }}
          opened={true}
          onClose={vi.fn()}
        />
      );

      expect(
        screen.getByText('Scheduled on beIN Sports 1 UHD')
      ).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('quality-pill-101'));
      expect(
        screen.queryByText('Scheduled on beIN Sports 1 UHD')
      ).not.toBeInTheDocument();
    });
  });
});
