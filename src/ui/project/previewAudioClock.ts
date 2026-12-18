export interface AudioClockCorrection {
  readonly align: boolean;
  readonly rate: number;
}

/**
 * Compare clocks on the same source-time axis. Most offset is corrected gently;
 * avoid issuing per-frame currentTime seeks (which restart the audio decoder).
 * A seek/resume always gets an explicit rebase, regardless of the cooldown.
 */
export function audioClockCorrection(source: number, audio: number, rate: number, force: boolean, sinceAlignMs: number): AudioClockCorrection {
  const error = source - audio;
  if (!Number.isFinite(error)) return { align:false, rate };
  if (force || (Math.abs(error) >= .090 && sinceAlignMs >= 220)) return { align:Math.abs(error) > .001, rate };
  if (Math.abs(error) <= .012) return { align:false, rate };
  const speedTrim = Math.max(-.034,Math.min(.034,error * .65));
  return { align:false, rate:rate * (1+speedTrim) };
}
