/**
 * Segment bookkeeping and the `media/screen_capture.json` manifest (task 3.4; Requirement 27.3).
 *
 * A recording consists of one or more capture RUNS: the first run starts at `start()`, and every
 * resume after a pause starts a new ffmpeg process (ffmpeg cannot pause), writing the next segment
 * numbers. Each run writes 5 s fragmented-MP4 segments `screen_NNNNN.mp4` and a CSV list. After
 * stop the segments of all runs are concatenated losslessly into `screen.mp4`.
 *
 * Mapping Source_Time → media time in screen.mp4 (for the editor, task 7.8): take the last run
 * with `sourceTimeStart <= t`; media time = `run.mediaStart + preroll + (t - run.sourceTimeStart)`, clamped
 * to `[run.mediaStart, run.mediaStart + run.mediaDuration]`. Before the first frame of a run
 * (startup latency after start/resume) the previous frame is held. See `sourceToMediaTime`.
 */
import { SEGMENT_PREFIX } from './ffmpegArgs';
import type { CaptureBackend } from '../../shared/capture';
import type { Rect } from '../../domain/coords';

export const SCREEN_CAPTURE_MANIFEST = 'screen_capture.json';
export const SCREEN_MANIFEST_VERSION = 1;

export interface SegmentEntry {
  readonly file: string;
  /** Start / end in seconds on the run's media timeline (from the segment muxer). */
  readonly start: number;
  readonly end: number;
}

/** Parses the segment muxer's CSV list (`name,start,end` per line; names may be quoted). */
export function parseSegmentCsv(text: string): SegmentEntry[] {
  const entries: SegmentEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const m = /^(?:"((?:[^"]|"")*)"|([^,]*)),([^,]+),([^,]+)$/.exec(line);
    if (!m) continue;
    const file = m[1] !== undefined ? m[1].replace(/""/g, '"') : (m[2] ?? '');
    const start = Number(m[3]);
    const end = Number(m[4]);
    if (file === '' || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    entries.push({ file, start, end });
  }
  return entries;
}

/** Segment number from a file name like `screen_00012.mp4`, or null. */
export function segmentNumber(fileName: string): number | null {
  const m = new RegExp(`^${SEGMENT_PREFIX}(\\d+)\\.mp4$`).exec(fileName);
  return m ? Number(m[1]) : null;
}

/** Segment files in a directory listing, sorted by number. */
export function listSegmentFiles(names: readonly string[]): string[] {
  return names
    .map((name) => ({ name, n: segmentNumber(name) }))
    .filter((e): e is { name: string; n: number } => e.n !== null)
    .sort((a, b) => a.n - b.n)
    .map((e) => e.name);
}

export type RunEndReason = 'stopped' | 'paused' | 'source_closed' | 'error';

export interface CaptureRun {
  readonly runIndex: number;
  /** Segment files of this run in order (names relative to media/). */
  readonly segments: readonly string[];
  readonly firstSegment: number;
  readonly lastSegment: number;
  /** Frames written (from ffmpeg's final progress report). */
  readonly frames: number;
  /** Start of this run in the concatenated screen.mp4, seconds. */
  readonly mediaStart: number;
  /** frames / fps. */
  readonly mediaDuration: number;
  /** Seconds of encoded video before the shared recording clock starts or resumes. */
  readonly preroll?: number;
  /** Estimated raw clock timestamp (ns, decimal string) of the run's first frame. */
  readonly firstFrameHrNs: string | null;
  /** Source_Time of the run's first frame; null when the clock was not running then. */
  readonly sourceTimeStart: number | null;
  /** Spread of the alignment samples in ms (log latency jitter; the error bound is the min latency). */
  readonly alignmentJitterMs: number | null;
  /** Spawn → first frame written, ms. */
  readonly startupMs: number;
  readonly endedReason: RunEndReason;
  /** Last ffmpeg error line, when the run ended with an error. */
  readonly error?: string;
}

export interface ScreenCaptureManifest {
  readonly version: typeof SCREEN_MANIFEST_VERSION;
  readonly backend: CaptureBackend;
  readonly sourceKind: 'monitor' | 'window' | 'region';
  readonly encoder: string;
  readonly fps: number;
  /** Encoded frame size (even). */
  readonly width: number;
  readonly height: number;
  /**
   * The captured area in physical virtual-desktop px at start (the window client area for window
   * capture; it moves with the window, see the windowRect events of the input log).
   */
  readonly captureRect: Rect | null;
  readonly hwnd?: string;
  readonly hmonitor?: string;
  readonly runs: readonly CaptureRun[];
  /** `screen.mp4` once concatenated; null while recording or when concat failed. */
  readonly screen: string | null;
  readonly concatError?: string;
  readonly endedReason: 'stopped' | 'source_closed' | 'error' | 'recording';
}

/**
 * Media time (seconds in screen.mp4) for a Source_Time, per the run mapping above. Null when no
 * run has a known sourceTimeStart.
 */
export function sourceToMediaTime(runs: readonly CaptureRun[], sourceTime: number): number | null {
  const timed = runs.filter((r): r is CaptureRun & { sourceTimeStart: number } => r.sourceTimeStart !== null);
  if (timed.length === 0) return null;
  let run = timed[0] as CaptureRun & { sourceTimeStart: number };
  for (const r of timed) if (r.sourceTimeStart <= sourceTime) run = r;
  const offset = Math.min((run.preroll ?? 0) + Math.max(sourceTime - run.sourceTimeStart, 0), run.mediaDuration);
  // Before the first run's first frame: show its first frame.
  return run.mediaStart + offset;
}
