/**
 * Keeps every WAV track on the Source_Time axis: frame index / sampleRate == Source_Time
 * (task 3.5, Requirement 2.4).
 *
 * Audio arrives in blocks stamped with the Source_Time of their first sample. The aligner
 * compares that time with the number of frames already written:
 *   - before the first sample, and over gaps, it pads silence,
 *   - when the device clock drifts against the recording clock by more than `toleranceSec`
 *     (20 ms) it corrects by padding silence or dropping samples, preferably at a quiet block;
 *     past `hardLimitSec` (40 ms) it corrects at once, keeping the error under 50 ms,
 *   - smaller differences are timestamp jitter and are ignored, so the audio stays continuous.
 * Blocks whose first sample has no Source_Time (before start, paused, after stop) are dropped
 * by the caller.
 */

export interface AlignOptions {
  readonly toleranceSec?: number;
  readonly hardLimitSec?: number;
}

export interface AlignState {
  /** Frames written to the file so far. */
  written: number;
  /** Frames still to drop from following blocks (a drop larger than one block). */
  dropDebt: number;
}

export interface BlockPlan {
  /** Silence frames to write before the block. */
  readonly pad: number;
  /** Frames to drop from the start of the block. */
  readonly skip: number;
  /** Set when this plan corrects drift (not for the leading silence of an empty file). */
  readonly correction?: { readonly atSec: number; readonly deltaFrames: number };
}

export function createAlignState(): AlignState {
  return { written: 0, dropDebt: 0 };
}

/**
 * Plans how to write one block of `frames` frames whose first sample is at `sourceSec`, and
 * advances `state` as if the plan were applied.
 */
export function planBlock(
  state: AlignState,
  block: { readonly sourceSec: number; readonly frames: number; readonly quiet: boolean },
  sampleRate: number,
  options: AlignOptions = {},
): BlockPlan {
  const tolerance = Math.round((options.toleranceSec ?? 0.02) * sampleRate);
  const hard = Math.round((options.hardLimitSec ?? 0.04) * sampleRate);
  const frames = Math.max(0, Math.floor(block.frames));

  let pad = 0;
  let skip = 0;
  let correction: BlockPlan['correction'];

  if (state.dropDebt > 0) {
    skip = Math.min(frames, state.dropDebt);
    state.dropDebt -= skip;
  } else {
    const expected = Math.max(0, Math.round(block.sourceSec * sampleRate));
    const diff = expected - state.written;
    const leading = state.written === 0;
    const needs = leading ? diff > 0 : Math.abs(diff) > tolerance;
    const now = leading || block.quiet || Math.abs(diff) > hard;
    if (needs && now) {
      if (diff > 0) {
        pad = diff;
      } else {
        skip = Math.min(frames, -diff);
        state.dropDebt = -diff - skip;
      }
      if (!leading) correction = { atSec: state.written / sampleRate, deltaFrames: diff };
    }
  }

  state.written += pad + (frames - skip);
  return correction ? { pad, skip, correction } : { pad, skip };
}

/** Frames to pad (positive) or cut (negative) so the file ends exactly at `durationSec`. */
export function finalPadding(state: AlignState, durationSec: number, sampleRate: number): number {
  return Math.max(0, Math.round(durationSec * sampleRate)) - state.written;
}

/** True if the block's RMS is below `thresholdDb` dBFS (a good place to insert/drop samples). */
export function isQuietBlock(samples: Float32Array, thresholdDb = -50): boolean {
  if (samples.length === 0) return true;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples.length);
  return 20 * Math.log10(Math.max(rms, 1e-12)) < thresholdDb;
}
