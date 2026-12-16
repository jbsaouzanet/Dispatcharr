# TV Guide Quality Variant Grouping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Group duplicate quality/codec channel rows (e.g., SD, HD, FHD, H265, UHD) into a single row in the TV Guide, with integrated quality selection for Watch Live (logo popover + program modal) and Record (one-off + series rules).

**Architecture:** All grouping runs client-side on top of `/api/channels/channels/summary/` using normalized base names plus EPG compatibility rules, keeping a reversible toolbar toggle and localStorage variant preferences. A grouped row preserves a stable canonical EPG-bearing channel identity (`groupKey`, sort order, 7-day schedule EPG) while `GuideRow` offers a logo quality popover and `ProgramDetailModal` offers inline quality pills wired to Watch Live and Record.

**Tech Stack:** React 19, Mantine 8 (`@mantine/core`), `react-window`, `lucide-react`, Vitest + React Testing Library.

**Spec:** [docs/superpowers/specs/2026-12-16-tv-guide-channel-grouping-design.md](file:///Users/jb/Documents/GitHub/Dispatcharr/docs/superpowers/specs/2026-12-16-tv-guide-channel-grouping-design.md)

## Global Constraints

- Do not modify backend models, Django views, `/api/channels/channels/summary/`, or `/api/epg/grid/`.
- Keep channel numbers (`beIN Sports 1` vs `beIN Sports 2`) and country prefixes (`FR | `, `UK | `) inside `baseName` so distinct channels or countries never merge.
- Never merge channels whose EPG source has `source_type === 'dummy'` (dummy EPG schedules are unique per `channel.uuid`).
- Never merge two channels with the same `baseName` if both have explicitly different non-empty regular `tvg_id`s.
- Preserve direct click-to-play behavior and existing UI unchanged when a channel has `variants.length <= 1` or when grouping is toggled off.
- Series rules (`Every episode`, `New episodes only`, `Customize rule...`) created from `ProgramDetailModal` -> `Record` must pin `channel_id` to the selected variant and inherit `epg_source_id` from the group's EPG-bearing variant if the chosen variant lacks `epg_data_id`.

## Review Focus

- **Duplicate quality labels in one group** (`beIN Sports 1 HD` + `beIN Sports 1 HD Backup` or two `HD` feeds): disambiguate display labels (e.g., via secondary tag or channel number) and keep `channel.id` as React keys so pills/menu items never collide.
- **Channel numbers vs. resolution tokens** (`beIN Sports 1`, `beIN Sports 2`, `RTL 9`, `TV5`): trailing numbers must remain in `baseName`; only explicit quality/codec tokens (`4K`, `UHD`, `FHD`, `1080P`, `H265`, `H.265`, `HEVC`, `HD`, `720P`, `SD`, `VIP`, `BACKUP`, `RAW`, `50FPS`, `60FPS`) are stripped.
- **Recording on an EPG-less variant** (`beIN Sports 1 H265` with `epg_data_id: null` grouped with `beIN Sports 1 HD`): `recordOne` must target `H265`'s `id`, `saveSeriesRule` must pass `channel_id: H265.id` AND inherit `HD`'s `epg_source_id`, and `Programs` on the grouped row must still render from `HD`'s EPG.
- **Dummy EPG isolation**: two dummy-EPG channels named `Sports Dummy HD` and `Sports Dummy FHD` must remain two separate rows.
- **Cross-country protection**: `FR | Eurosport 1 HD` and `UK | Eurosport 1 HD` without EPG must stay separate rows when `selectedGroupId === 'all'`.

---

### Task 1: Local Variant Preference Storage (`guideVariantPrefs.js`)

**Files:**
- Create: `frontend/src/utils/guideVariantPrefs.js`
- Test: `frontend/src/utils/__tests__/guideVariantPrefs.test.js`

**Interfaces:**
- Consumes: `readStoredJSON`, `writeStoredJSON` from `frontend/src/hooks/useBrowserStorage.js`.
- Produces:
  - `GUIDE_GROUP_VARIANTS_KEY = 'tvGuide.groupVariants'`
  - `GUIDE_PREFERRED_VARIANTS_KEY = 'tvGuide.preferredVariantByGroup'`
  - `loadGroupVariantsEnabled(): boolean`
  - `saveGroupVariantsEnabled(enabled: boolean): void`
  - `loadPreferredVariants(): Record<string, string | number>`
  - `savePreferredVariant(currentMap: Record<string, string | number>, groupKey: string, channelId: string | number): Record<string, string | number>`

- [ ] **Step 1: Write the failing test**

```javascript
// frontend/src/utils/__tests__/guideVariantPrefs.test.js
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readStoredJSON, writeStoredJSON } from '../../hooks/useBrowserStorage';
import {
  GUIDE_GROUP_VARIANTS_KEY,
  GUIDE_PREFERRED_VARIANTS_KEY,
  loadGroupVariantsEnabled,
  saveGroupVariantsEnabled,
  loadPreferredVariants,
  savePreferredVariant,
} from '../guideVariantPrefs';

vi.mock('../../hooks/useBrowserStorage', () => ({
  readStoredJSON: vi.fn(),
  writeStoredJSON: vi.fn(),
}));

describe('guideVariantPrefs', () => {
  beforeEach(() => vi.clearAllMocks());

  it('defaults groupVariantsEnabled to true for non-boolean stored values', () => {
    readStoredJSON.mockReturnValueOnce('invalid');
    expect(loadGroupVariantsEnabled()).toBe(true);
    expect(readStoredJSON).toHaveBeenCalledWith(GUIDE_GROUP_VARIANTS_KEY, true);
  });

  it('returns false when stored groupVariantsEnabled is false', () => {
    readStoredJSON.mockReturnValueOnce(false);
    expect(loadGroupVariantsEnabled()).toBe(false);
  });

  it('persists groupVariantsEnabled as boolean', () => {
    saveGroupVariantsEnabled(false);
    expect(writeStoredJSON).toHaveBeenCalledWith(GUIDE_GROUP_VARIANTS_KEY, false);
  });

  it('validates preferredVariants map and rejects arrays/null', () => {
    readStoredJSON.mockReturnValueOnce(['bad']);
    expect(loadPreferredVariants()).toEqual({});
    readStoredJSON.mockReturnValueOnce({ 'bein sports 1': 42 });
    expect(loadPreferredVariants()).toEqual({ 'bein sports 1': 42 });
  });

  it('updates and persists preferred variant by groupKey', () => {
    const next = savePreferredVariant({ 'canal+': 10 }, 'bein sports 1', 42);
    expect(next).toEqual({ 'canal+': 10, 'bein sports 1': 42 });
    expect(writeStoredJSON).toHaveBeenCalledWith(GUIDE_PREFERRED_VARIANTS_KEY, next);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest --run src/utils/__tests__/guideVariantPrefs.test.js`
Expected: FAIL with module not found `../guideVariantPrefs`.

- [ ] **Step 3: Implement `frontend/src/utils/guideVariantPrefs.js`**

Export `GUIDE_GROUP_VARIANTS_KEY`, `GUIDE_PREFERRED_VARIANTS_KEY`, `loadGroupVariantsEnabled`, `saveGroupVariantsEnabled`, `loadPreferredVariants`, and `savePreferredVariant` using `readStoredJSON` and `writeStoredJSON`, ignoring invalid/non-object values on load and non-string `groupKey` or null/undefined `channelId` on save.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest --run src/utils/__tests__/guideVariantPrefs.test.js`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/utils/guideVariantPrefs.js frontend/src/utils/__tests__/guideVariantPrefs.test.js
git commit -m "feat(guide): add local storage helpers for channel variant grouping preferences"
```

---

### Task 2: Quality Extraction, Channel Grouping, and EPG Inheritance (`guideUtils.js`)

**Files:**
- Modify: `frontend/src/utils/guideUtils.js:1-175`
- Test: `frontend/src/pages/__tests__/guideUtils.test.js`

**Interfaces:**
- Consumes: `buildChannelIdMap`, `mapProgramsByChannel` in `frontend/src/utils/guideUtils.js`.
- Produces:
  - `extractChannelQuality(channelName: string): { label: string, rank: number, baseName: string, extraTag: string | null }`
    - `rank` scale: `4K`/`UHD` = 5, `FHD`/`1080P` = 4, `H265`/`H.265`/`HEVC` = 3 (if combined with resolution, e.g. `FHD H265`, keep highest resolution rank + boost `0.5` so `UHD H265` > `UHD` and `FHD H265` > `FHD`, or combined label `'FHD H265'`), `HD`/`720P` = 2, `SD` = 1, none = 0.
    - `extraTag`: optional secondary token (`VIP`, `BACKUP`, `RAW`, `50FPS`, `60FPS`) used to disambiguate duplicate quality labels.
    - `baseName`: lowercased trimmed name with `[...]` tags, quality/codec/extra tokens, and dangling separators (`-`, `|`, `:`) removed, **preserving** country prefixes (`FR | ...`) and channel numbers (`1`, `2`, `10`).
  - `groupGuideChannels(channels: Array<Channel>, tvgsById: Object, epgs: Object, options?: { enabled?: boolean, preferredVariants?: Record<string, string | number> }): Array<GroupedChannelEntry>`
    - Each `GroupedChannelEntry` is spread from `canonicalChannel` (so `.id`, `.name`, `.logo_id`, `.channel_number`, `.epg_data_id`, `.channel_group_id` work seamlessly in existing helpers), plus:
      - `isGroup: boolean` (`variants.length > 1`)
      - `groupKey: string`
      - `canonicalChannel: Channel` (variant with EPG + logo + highest quality rank)
      - `epgChannel: Channel` (first variant with valid `epg_data_id`, else `canonicalChannel`)
      - `preferredChannel: Channel` (matching `preferredVariants[groupKey]`, else `variants[0].channel`)
      - `variants: Array<{ channel: Channel, qualityLabel: string, qualityRank: number }>` (disambiguated `qualityLabel` when duplicates exist)
      - `variantChannelIds: Array<string | number>`
  - `mapGroupedProgramsByChannel(programsByChannelId: Map<any, Array>, groupedChannels: Array<GroupedChannelEntry>): Map<any, Array>`
    - Returns a `Map` keyed by `entry.id` (`canonicalChannel.id`) containing the programs of the first variant in `entry.variantChannelIds` that has programs in `programsByChannelId` (so EPG-less variants or groups whose `canonicalChannel` lacks programs inherit the group's EPG).

- [ ] **Step 1: Write the failing tests in `frontend/src/pages/__tests__/guideUtils.test.js`**

Add a `describe('extractChannelQuality', ...)` and `describe('groupGuideChannels & mapGroupedProgramsByChannel', ...)` block testing:
1. `extractChannelQuality('beIN Sports 1 SD')` -> `{ label: 'SD', rank: 1, baseName: 'bein sports 1' }`.
2. `extractChannelQuality('beIN Sports 1 FHD H265')` -> `label` includes `'FHD'` and `'H265'`, `baseName: 'bein sports 1'`, `rank > 4`.
3. `extractChannelQuality('beIN Sports 1 4K')` and `'beIN Sports 1 UHD'` -> `rank >= 5`, `baseName: 'bein sports 1'`.
4. Channel numbers preserved: `extractChannelQuality('beIN Sports 1 HD').baseName !== extractChannelQuality('beIN Sports 2 HD').baseName`.
5. Country prefixes preserved: `extractChannelQuality('FR | Eurosport 1 HD').baseName !== extractChannelQuality('UK | Eurosport 1 HD').baseName`.
6. `groupGuideChannels` merges `beIN Sports 1 SD/HD/FHD/H265/UHD` sharing `tvg_id` (and an EPG-less `H265` variant) into 1 entry with `variants` sorted highest-to-lowest rank, `canonicalChannel` having EPG, and `preferredChannel` honoring `preferredVariants[groupKey]`.
7. Duplicate quality labels (`beIN Sports 1 HD` + `beIN Sports 1 HD Backup`) get distinct `qualityLabel`s in `variants`.
8. Two channels with same `baseName` but different regular `tvg_id`s are NOT merged; two dummy-EPG (`source_type: 'dummy'`) channels with same `baseName` are NOT merged.
9. `enabled: false` returns one ungrouped entry per channel with `variants.length === 1` and `isGroup === false`.
10. `mapGroupedProgramsByChannel` resolves programs for the grouped row from the EPG-bearing variant even when another variant in `variantChannelIds` has no EPG.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest --run src/pages/__tests__/guideUtils.test.js`
Expected: FAIL with `extractChannelQuality is not a function` / `groupGuideChannels is not a function`.

- [ ] **Step 3: Implement `extractChannelQuality`, `groupGuideChannels`, and `mapGroupedProgramsByChannel` in `frontend/src/utils/guideUtils.js`**

Follow the exact interfaces and rules above:
- Keep quality regex strict on word boundaries / brackets (`4K`, `UHD`, `FHD`, `1080P`, `H265`, `H.265`, `HEVC`, `HD`, `720P`, `SD`, `VIP`, `BACKUP`, `RAW`, `50FPS`, `60FPS`) while keeping country prefixes (`FR | `) and channel numbers intact.
- In `groupGuideChannels`: bucket by `baseName` for non-dummy channels; partition buckets so channels with different non-empty regular `tvg_id`s never merge, while an EPG-less channel with the same `baseName` attaches to the single EPG-bearing bucket (or merges when there is only one bucket for that `baseName`). Disambiguate duplicate `qualityLabel`s within a group using `extraTag` or `#${channel.channel_number}` (or `#${idx + 1}`).
- In `mapGroupedProgramsByChannel`: for each `entry`, copy the first non-empty program array found across `entry.variantChannelIds` (preferring `entry.epgChannel.id` first).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest --run src/pages/__tests__/guideUtils.test.js`
Expected: PASS (all existing + 10 new tests).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/utils/guideUtils.js frontend/src/pages/__tests__/guideUtils.test.js
git commit -m "feat(guide): add quality extraction, channel variant grouping, and EPG inheritance"
```

---

### Task 3: Channel Quality Popover & Badge in `GuideRow.jsx`

**Files:**
- Modify: `frontend/src/components/GuideRow.jsx:1-284`
- Test: `frontend/src/components/__tests__/GuideRow.test.jsx`

**Interfaces:**
- Consumes: `channel.variants`, `channel.preferredChannel`, `channel.isGroup`, and `data.handleLogoClick(channelToPlay, event, groupEntry)` from `Guide.jsx`.
- Produces:
  - When `variants.length <= 1`: clicking the logo box calls `handleLogoClick(channel, event)` directly (exact existing behavior).
  - When `variants.length > 1`:
    - Displays a compact quality/count badge on the logo tile (top-right, `data-testid="variant-count-badge"`, e.g. `${variants.length}x` with tooltip listing quality labels).
    - Clicking the logo box opens a Mantine `Popover` (`opened={menuOpen}`, `onChange={setMenuOpen}`, `withinPortal`) listing each variant button (`data-testid={`variant-option-${v.channel.id}`}`) with its `qualityLabel` badge, `channel_number`, `channel.name`, and active checkmark if `v.channel.id === activeId`.
    - Clicking a variant option closes the popover and calls `handleLogoClick(v.channel, event, channel)`.

- [ ] **Step 1: Write the failing tests in `frontend/src/components/__tests__/GuideRow.test.jsx`**

Update the `@mantine/core` mock in `GuideRow.test.jsx` to include `Badge`, `Popover` (with `Popover.Target` and `Popover.Dropdown` rendering dropdown when `opened` is true), `Stack`, `Group`, `UnstyledButton`. Add tests:
1. Ungrouped channel (`variants` absent or length 1): renders no `variant-count-badge` and calls `handleLogoClick(mockChannel, event)` directly on logo click.
2. Grouped channel (`variants` with `UHD`, `FHD`, `SD`): renders `variant-count-badge`, does NOT immediately call `handleLogoClick` on logo click, opens the quality popover showing all 3 quality labels, and clicking `SD` calls `handleLogoClick(sdChannel, event, groupedChannel)` and closes the popover.
3. Active/preferred variant shows an active indicator (`aria-current="true"` or `data-active="true"`) matching `preferredChannel.id`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest --run src/components/__tests__/GuideRow.test.jsx`
Expected: FAIL (badge/popover not implemented).

- [ ] **Step 3: Implement variant badge and logo `Popover` in `frontend/src/components/GuideRow.jsx`**

Keep row height (`rowHeight`), `PlaceholderProgram`, horizontal culling, and `CalendarDays` 7-day schedule button intact. Wrap the logo `<Box className="channel-logo">` with Mantine `Popover` only when `hasVariants` (`Array.isArray(channel.variants) && channel.variants.length > 1`), stopping propagation appropriately so `7-day schedule` clicks don't trigger the popover.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest --run src/components/__tests__/GuideRow.test.jsx`
Expected: PASS (all existing + new tests).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/GuideRow.jsx frontend/src/components/__tests__/GuideRow.test.jsx
git commit -m "feat(guide): add quality variant badge and live-stream popover in GuideRow"
```

---

### Task 4: Integrated Quality Selector in `ProgramDetailModal.jsx`

**Files:**
- Modify: `frontend/src/components/ProgramDetailModal.jsx:66-125,152-298`
- Test: `frontend/src/components/__tests__/ProgramDetailModal.test.jsx`

**Interfaces:**
- Consumes:
  - Optional props on `ProgramDetailModal`:
    - `variants?: Array<{ channel: Channel, qualityLabel: string, qualityRank: number }>`
    - `preferredChannelId?: string | number`
    - `onSelectVariant?: (channel: Channel) => void`
    - `recording?: Recording | null`
    - `onRecord?: (program: Program, selectedChannel: Channel) => void`
- Produces:
  - Local `activeChannelId` synced on open to `preferredChannelId ?? channel?.id ?? variants?.[0]?.channel?.id`.
  - `activeChannel` resolved from `variants` matching `activeChannelId`, falling back to `channel`.
  - Modal title shows `${activeChannel.channel_number ? `${activeChannel.channel_number} - ` : ''}${activeChannel.name}`.
  - When `variants.length > 1`, renders a quality selector (`data-testid="program-quality-selector"`) with one button per variant (`data-testid={`quality-pill-${v.channel.id}`}`, `aria-pressed={v.channel.id === activeChannel.id}`). Clicking a pill updates `activeChannelId` and invokes `onSelectVariant?.(v.channel)`.
  - `Watch Live` calls `showVideo(getShowVideoUrl(activeChannel, env_mode), 'live', { name: activeChannel.name })`.
  - `Record` calls `onRecord(program, activeChannel)`.
  - If `recording` exists and `String(recording.channel) !== String(activeChannel?.id)`, displays an info text (`Scheduled on <matchingVariantName>`).

- [ ] **Step 1: Write the failing tests in `frontend/src/components/__tests__/ProgramDetailModal.test.jsx`**

Add tests in `ProgramDetailModal.test.jsx` (updating `@mantine/core` mock if needed for `Tooltip` / `Box`):
1. When `variants` is omitted or has 1 entry, `program-quality-selector` is not rendered and existing behavior is unchanged.
2. When `variants` has `UHD` (ch 101) and `H265` (ch 102) with `preferredChannelId: 102`, `program-quality-selector` renders both pills, `102` is pressed, modal title shows `102 - beIN Sports 1 H265`, and clicking `Watch Live` calls `getShowVideoUrl` & `showVideo` with `H265`.
3. Clicking the `UHD` pill updates the modal title to `101 - beIN Sports 1 UHD`, invokes `onSelectVariant(uhdChannel)`, and clicking `Record` calls `onRecord(baseProgram, uhdChannel)`.
4. When `recording` is on channel `101` while `102` is active, displays `"Scheduled on beIN Sports 1 UHD"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest --run src/components/__tests__/ProgramDetailModal.test.jsx`
Expected: FAIL (`program-quality-selector` not found).

- [ ] **Step 3: Implement quality selector and active-variant wiring in `frontend/src/components/ProgramDetailModal.jsx`**

Implement `activeChannelId` state initialized on `opened`/`channel?.id`/`preferredChannelId`, render compact quality pills right above the `Watch Live` / `Record` `<Group>`, update `handleWatchLive`, `handleRecord`, modal `title`, and the cross-variant `recording` note.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest --run src/components/__tests__/ProgramDetailModal.test.jsx`
Expected: PASS (all existing + 4 new tests).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/ProgramDetailModal.jsx frontend/src/components/__tests__/ProgramDetailModal.test.jsx
git commit -m "feat(guide): add integrated quality variant selector to ProgramDetailModal"
```

---

### Task 5: Wire Grouping, Toggle, Search/Schedule & Series Rule Pinning in `Guide.jsx` & `ProgramRecordingModal.jsx`

**Files:**
- Modify: `frontend/src/components/forms/ProgramRecordingModal.jsx:8-25,131-158`
- Modify: `frontend/src/pages/Guide.jsx` (state, `groupedChannels`, `programsByChannelId`, `handleLogoClick`, `openRecordChoice`, `saveSeriesRule`, `jumpToTime`, toolbar `Switch` + count, `ProgramDetailModal`, `ProgramRecordingModal`, `ProgramSearchModal`, `ChannelScheduleModal`)
- Test: `frontend/src/pages/__tests__/Guide.test.jsx`

**Interfaces:**
- Consumes:
  - `groupGuideChannels`, `mapGroupedProgramsByChannel` from `guideUtils.js`
  - `loadGroupVariantsEnabled`, `saveGroupVariantsEnabled`, `loadPreferredVariants`, `savePreferredVariant` from `guideVariantPrefs.js`
  - `GuideRow` logo popover callback `handleLogoClick(channelToPlay, event, groupEntry)`
  - `ProgramDetailModal` props `variants`, `preferredChannelId`, `onSelectVariant`, `onRecord(program, targetChannel)`
- Produces:
  - `ProgramRecordingModal` optional `channelId?: string | number` prop included in `SeriesRuleEditorModal`'s `initialRule`.
  - Toolbar `"Group qualities"` `Switch` (`data-testid="group-variants-toggle"`), checked by default, persisted via `saveGroupVariantsEnabled`.
  - `groupedChannels` passed to `VariableSizeList` (`filteredChannels` in `listData`), `computeRowHeights`, `itemKey` (`entry.groupKey`), and channel counter (`N channels`, with tooltip showing total ungrouped streams when grouping hides duplicates).
  - `openRecordChoice(program, targetChannel)`: resolves `epgSourceId` from `targetChannel.epg_data_id` OR fallback `groupEntry.epgChannel.epg_data_id`.
  - `saveSeriesRule(program, mode)`: includes `channel_id: recordChoiceChannel.id` in `createSeriesRule(...)` and inherits `epg_source_id` from `groupEntry.epgChannel` when `recordChoiceChannel` lacks `epg_data_id`.
  - `ProgramSearchModal` receives grouped `canonicalChannel` options when grouping is enabled, and its `onRecordProgram` targets `groupEntry.preferredChannel`. `ChannelScheduleModal` receives `groupEntry.canonicalChannel`.

- [ ] **Step 1: Write the failing tests in `frontend/src/pages/__tests__/Guide.test.jsx`**

Check `Guide.test.jsx`'s existing `@mantine/core` mock (add `Switch` if not already mocked; check existing `GuideRow` / `ProgramDetailModal` mocks). Add tests covering:
1. When `/api/channels/channels/summary/` returns `beIN Sports 1 UHD`, `beIN Sports 1 FHD`, and `beIN Sports 1 H265` (with `H265` lacking `epg_data_id`) sharing/matching `beIN Sports 1`, `Guide` renders **1 row** (`2 channels` -> `1 channel`) with `group-variants-toggle` checked by default.
2. Toggling `group-variants-toggle` off expands back to **3 rows** and calls `writeStoredJSON(GUIDE_GROUP_VARIANTS_KEY, false)`.
3. Clicking a program on the grouped row passes all 3 `variants` to `ProgramDetailModal`, selecting `H265` persists `preferredVariantByGroup`, and triggering `Record` -> `Every episode` calls `API.createSeriesRule` with `channel_id: <H265.id>` and inherited `epg_source_id` from `UHD`/`FHD`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest --run src/pages/__tests__/Guide.test.jsx`
Expected: FAIL on the new grouping/toggle/series-rule assertions.

- [ ] **Step 3: Implement changes in `ProgramRecordingModal.jsx` and `Guide.jsx`**

1. In `ProgramRecordingModal.jsx`: accept optional `channelId` prop and merge `...(channelId ? { channel_id: Number(channelId) || channelId } : {})` into `initialRule` (both when editing `existingRule` and when creating a new rule).
2. In `Guide.jsx`:
   - Add `groupVariantsEnabled` & `preferredVariants` state via `guideVariantPrefs.js`.
   - Derive `groupedChannels` via `useMemo(() => groupGuideChannels(filteredChannels, tvgsById, epgs, { enabled: groupVariantsEnabled, preferredVariants }), ...)` and `channelGroupByChannelId` Map (`variantChannelId -> groupEntry`).
   - Derive `groupedProgramsByChannelId` via `mapGroupedProgramsByChannel(rawProgramsByChannelId, groupedChannels)`.
   - Use `groupedChannels` for `rowHeights`, `itemKey` (`groupedChannels[index]?.groupKey ?? groupedChannels[index]?.id ?? index`), `VariableSizeList`, `visibleViewportProgramCount`, `scrollToNow` / `jumpToTime` (`ch.id === target.id || ch.variantChannelIds?.includes(target.id)`), and the channel counter.
   - Add the Mantine `Switch` (`label="Group qualities"`, `data-testid="group-variants-toggle"`) in the filter toolbar.
   - Update `handleLogoClick(channel, event, groupEntry)` to save `preferredVariant` when `groupEntry?.isGroup` and play `channel`.
   - Update `handleSelectVariant(groupKey, variantChannel)` to save `preferredVariant` and update `selectedChannel` when `ProgramDetailModal` is open.
   - Update `openRecordChoice`, `saveSeriesRule`, and `<ProgramRecordingModal channelId={recordChoiceChannel?.id} epgSourceId={resolvedEpgSourceId} />` so `channel_id` and inherited `epg_source_id` work even for EPG-less variants.
   - Pass grouped channels to `ProgramSearchModal` when `groupVariantsEnabled` is true, and resolve `preferredChannel` / `canonicalChannel` for `onRecordProgram` and `ChannelScheduleModal`.

- [ ] **Step 4: Run Guide and full frontend test suite + lint/build check**

Run:
- `cd frontend && npx vitest --run src/pages/__tests__/Guide.test.jsx`
- `cd frontend && npm test`
- `cd frontend && npm run lint`
Expected: All tests PASS with 0 errors and lint passes cleanly.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/forms/ProgramRecordingModal.jsx frontend/src/pages/Guide.jsx frontend/src/pages/__tests__/Guide.test.jsx
git commit -m "feat(guide): wire quality variant grouping, toolbar toggle, and variant-aware recording"
```
