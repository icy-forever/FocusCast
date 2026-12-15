/**
 * Editing algorithms for Cut_Ranges and Speed_Ranges (Requirements 20.1, 20.2, 20.3, 20.4, 20.10).
 *
 * Every function is pure: inputs are never mutated and the result is always a new array of new
 * objects. New ids come from the injected `newId`, so results are deterministic in tests. `newId`
 * must return ids that are unique across the whole project (the project schema requires it); an
 * empty id, a reserved trim id, or an id already used in the edited list throws.
 *
 * Times are Source_Time seconds unless a parameter says Output_Time. Ranges are half-open
 * `[start, end)`, as in the Time_Mapper. Range bounds are clamped to [0, duration]; NaN bounds and
 * invalid durations throw a RangeError.
 *
 * Cuts:
 *   - Each cut edit is stored as its own Cut_Range. Overlapping or touching cuts are not merged
 *     here; the Time_Mapper unions them for playback. That keeps undo granular, and a cut marker
 *     lists every merged id, so restoring the marker restores all of them (20.10).
 *   - Trimming the start or end (20.2) is a cut that starts at 0 or ends at `duration`, with the
 *     fixed id TRIM_START_ID or TRIM_END_ID. There is at most one of each.
 *   - Restoring a marker removes every cut merged into it, including a trim cut that touches it.
 *
 * Speed ranges:
 *   - Results are sorted by start and pairwise non-overlapping (touching allowed), provided the
 *     input list was non-overlapping. A new range wins over the parts of existing ranges it
 *     overlaps (20.4): those are trimmed, split or removed. A split keeps the original id on the
 *     left part and gets a new id for the right part.
 *   - Speed 1 means normal speed. Inserting it clears the region without storing a 1x range.
 *   - Speed ranges may cover cut time; the cut wins at playback (20.4, handled by the Time_Mapper).
 *
 * Output-selection helpers convert a selection made on the output timeline (Output_Time) to
 * Source_Time with the Time_Mapper. A selection end that falls exactly on a cut marker maps to the
 * source time just before the cut, so the converted range does not reach into that cut.
 */
import type { CutRange, SpeedRange } from './model';
import { createTimeMapper, type CutMarker, type TimeMapper } from './timeMapper';

/** Returns a new id; must be unique across the project. */
export type IdFactory = () => string;

/** Playback speed limits (Requirement 20.3). */
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 8;

/** Speed shortcut options shown in the timeline (Requirement 20.3). */
export const SPEED_PRESETS = [0.5, 1.5, 2, 4, 8] as const;
export type SpeedPreset = (typeof SPEED_PRESETS)[number];

/** Fixed ids of the trim cuts (Requirement 20.2). */
export const TRIM_START_ID = 'trim_start';
export const TRIM_END_ID = 'trim_end';

/** A Source_Time interval `[start, end)`. */
export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

/** A Source_Time interval with a playback speed. */
export interface SpeedSpan extends SourceSpan {
  readonly speed: number;
}

/** The parts of a project that define the output timeline; a ProjectModel fits as is. */
export interface TimelineEdits {
  readonly duration: number;
  readonly cutRanges: readonly Readonly<CutRange>[];
  readonly speedRanges: readonly Readonly<SpeedRange>[];
}

type CutList = readonly Readonly<CutRange>[];
type SpeedList = readonly Readonly<SpeedRange>[];

// ---------------------------------------------------------------------------------------------
// Cuts
// ---------------------------------------------------------------------------------------------

/**
 * Appends `range` as a new Cut_Range (Requirement 20.1). The range is clamped to [0, duration];
 * if nothing is left (including `end <= start`) the cuts are returned unchanged and no id is used.
 */
export function addCut(cuts: CutList, range: SourceSpan, duration: number, newId: IdFactory): CutRange[] {
  const out = cuts.map(copyCut);
  const span = clampSpan(range, requireDuration(duration));
  if (span === null) return out;
  out.push({ id: takeId(newId, idSet(cuts)), start: span.start, end: span.end });
  return out;
}

/**
 * Cuts the output selection between `outA` and `outB` (Output_Time, in any order). The selection
 * is converted to Source_Time with the current edits and added with `addCut`. A selection that
 * spans an existing cut produces a cut overlapping it, which plays the same. An empty selection
 * returns the cuts unchanged.
 */
export function addCutFromOutputSelection(
  timeline: TimelineEdits,
  outA: number,
  outB: number,
  newId: IdFactory,
): CutRange[] {
  const span = outputSelectionToSource(timeline, outA, outB);
  if (span === null) return timeline.cutRanges.map(copyCut);
  return addCut(timeline.cutRanges, span, timeline.duration, newId);
}

/**
 * Sets the start trim (Requirement 20.2): the output begins at Source_Time `sourceT`. Replaces the
 * TRIM_START_ID cut `[0, sourceT)` in place, appends it if missing, and removes it when `sourceT`
 * is 0 or less. `sourceT` is clamped to [0, duration]. The end trim is not consulted, so the two
 * trims may overlap; keeping them apart is up to the caller.
 */
export function setTrimStart(cuts: CutList, sourceT: number, duration: number): CutRange[] {
  const t = clamp(requireTime(sourceT, 'sourceT'), 0, requireDuration(duration));
  return replaceCut(cuts, TRIM_START_ID, t > 0 ? { id: TRIM_START_ID, start: 0, end: t } : null);
}

/**
 * Sets the end trim (Requirement 20.2): the output ends at Source_Time `sourceT`. Maintains the
 * TRIM_END_ID cut `[sourceT, duration)` like `setTrimStart`, removing it when `sourceT` is
 * `duration` or more.
 */
export function setTrimEnd(cuts: CutList, sourceT: number, duration: number): CutRange[] {
  const d = requireDuration(duration);
  const t = clamp(requireTime(sourceT, 'sourceT'), 0, d);
  return replaceCut(cuts, TRIM_END_ID, t < d ? { id: TRIM_END_ID, start: t, end: d } : null);
}

/** Restores the source time behind a cut marker by removing every cut merged into it (20.10). */
export function restoreCut(cuts: CutList, marker: Pick<CutMarker, 'cutIds'>): CutRange[] {
  const ids = new Set(marker.cutIds);
  return cuts.filter((cut) => !ids.has(cut.id)).map(copyCut);
}

/**
 * Restores the cut marker nearest to `outputT` within `tolerance` seconds (see
 * `TimeMapper.cutAt`). Returns the cuts unchanged when no marker is that close.
 */
export function restoreCutAtOutput(timeline: TimelineEdits, outputT: number, tolerance = 0): CutRange[] {
  const marker = mapperOf(timeline).cutAt(outputT, tolerance);
  return marker === null ? timeline.cutRanges.map(copyCut) : restoreCut(timeline.cutRanges, marker);
}

// ---------------------------------------------------------------------------------------------
// Speed ranges
// ---------------------------------------------------------------------------------------------

/**
 * Inserts a Speed_Range (Requirements 20.3, 20.4). The range is clamped to [0, duration]; existing
 * ranges lose the overlapped parts. Speed 1 clears the region instead of storing a range. The
 * result is sorted by start. Throws a RangeError unless MIN_SPEED <= speed <= MAX_SPEED. If the
 * clamped range is empty, the ranges are returned unchanged (sorted) and no id is used.
 */
export function insertSpeedRange(
  speeds: SpeedList,
  range: SpeedSpan,
  duration: number,
  newId: IdFactory,
): SpeedRange[] {
  const speed = requireSpeed(range.speed);
  const span = clampSpan(range, requireDuration(duration));
  const sorted = sortByStart(speeds.map(copySpeed));
  if (span === null) return sorted;

  const taken = idSet(speeds);
  const out: SpeedRange[] = [];
  if (speed !== 1) out.push({ id: takeId(newId, taken), start: span.start, end: span.end, speed });
  for (const existing of sorted) {
    if (existing.end <= span.start || existing.start >= span.end) {
      out.push(existing);
      continue;
    }
    const keepsLeft = existing.start < span.start;
    if (keepsLeft) out.push({ ...existing, end: span.start });
    if (existing.end > span.end) {
      out.push({ ...existing, id: keepsLeft ? takeId(newId, taken) : existing.id, start: span.end });
    }
  }
  return sortByStart(out);
}

/**
 * Sets the speed of the output selection between `outA` and `outB` (Output_Time, in any order).
 * The selection is converted to Source_Time with the current edits and inserted with
 * `insertSpeedRange`; the source range may include cut time, where the cut wins. Throws a
 * RangeError for an invalid speed, even when the selection is empty.
 */
export function insertSpeedFromOutputSelection(
  timeline: TimelineEdits,
  outA: number,
  outB: number,
  speed: number,
  newId: IdFactory,
): SpeedRange[] {
  requireSpeed(speed);
  const span = outputSelectionToSource(timeline, outA, outB);
  if (span === null) return sortByStart(timeline.speedRanges.map(copySpeed));
  return insertSpeedRange(timeline.speedRanges, { ...span, speed }, timeline.duration, newId);
}

/** Removes the Speed_Range with `id` (no-op for an unknown id), keeping the order of the rest. */
export function removeSpeedRange(speeds: SpeedList, id: string): SpeedRange[] {
  return speeds.filter((range) => range.id !== id).map(copySpeed);
}

// ---------------------------------------------------------------------------------------------
// Output selections
// ---------------------------------------------------------------------------------------------

/**
 * Source_Time span shown by the output selection between `outA` and `outB` (in any order, clamped
 * to the output length), or null if the selection is empty. The start maps like
 * `TimeMapper.toSource` (just after a cut on a marker); the end maps to the source time just
 * before a cut when it falls exactly on a cut marker.
 */
export function outputSelectionToSource(timeline: TimelineEdits, outA: number, outB: number): SourceSpan | null {
  requireTime(outA, 'outA');
  requireTime(outB, 'outB');
  const mapper = mapperOf(timeline);
  const total = mapper.totalOutput();
  const lo = clamp(Math.min(outA, outB), 0, total);
  const hi = clamp(Math.max(outA, outB), 0, total);
  if (!(hi > lo)) return null;
  const start = mapper.toSource(lo);
  const end = sourceBefore(mapper, hi);
  return end > start ? { start, end } : null;
}

/** Source_Time reached just before Output_Time `outputT`: the cut start on a cut marker. */
function sourceBefore(mapper: TimeMapper, outputT: number): number {
  const marker = mapper.cutAt(outputT, 0);
  return marker !== null && marker.outputTime === outputT ? marker.sourceStart : mapper.toSource(outputT);
}

function mapperOf(timeline: TimelineEdits): TimeMapper {
  return createTimeMapper(timeline.duration, timeline.cutRanges, timeline.speedRanges);
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Copies `cuts` with the `id` cut replaced by `replacement` (or removed when null). */
function replaceCut(cuts: CutList, id: string, replacement: CutRange | null): CutRange[] {
  const out: CutRange[] = [];
  let placed = false;
  for (const cut of cuts) {
    if (cut.id !== id) out.push(copyCut(cut));
    else if (replacement !== null && !placed) {
      out.push(replacement);
      placed = true;
    }
  }
  if (replacement !== null && !placed) out.push(replacement);
  return out;
}

function copyCut(cut: Readonly<CutRange>): CutRange {
  return { id: cut.id, start: cut.start, end: cut.end };
}

function copySpeed(range: Readonly<SpeedRange>): SpeedRange {
  return { id: range.id, start: range.start, end: range.end, speed: range.speed };
}

function sortByStart<T extends SourceSpan>(items: T[]): T[] {
  return items.sort((a, b) => a.start - b.start || a.end - b.end);
}

function idSet(items: readonly { readonly id: string }[]): Set<string> {
  return new Set(items.map((item) => item.id));
}

/** Calls `newId`, checks the id is usable and marks it taken. */
function takeId(newId: IdFactory, taken: Set<string>): string {
  const id = newId();
  if (typeof id !== 'string' || id === '' || id === TRIM_START_ID || id === TRIM_END_ID || taken.has(id)) {
    throw new Error(`newId returned an empty, reserved or already used id: ${JSON.stringify(id)}`);
  }
  taken.add(id);
  return id;
}

function clampSpan(range: SourceSpan, duration: number): SourceSpan | null {
  const start = clamp(requireTime(range.start, 'start'), 0, duration);
  const end = clamp(requireTime(range.end, 'end'), 0, duration);
  return start < end ? { start, end } : null;
}

function requireSpeed(speed: number): number {
  if (!(speed >= MIN_SPEED && speed <= MAX_SPEED)) {
    throw new RangeError(`speed must be between ${MIN_SPEED} and ${MAX_SPEED}, got ${speed}`);
  }
  return speed;
}

function requireDuration(duration: number): number {
  if (!Number.isFinite(duration) || duration < 0) {
    throw new RangeError(`duration must be a finite number >= 0, got ${duration}`);
  }
  return duration;
}

function requireTime(t: number, name: string): number {
  if (Number.isNaN(t)) throw new RangeError(`${name} must not be NaN`);
  return t;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}
