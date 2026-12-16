import type { Style } from './model';

export type ClickSoundName = Style['clickEffect']['sound']['id'];

const TAU = Math.PI * 2;
const LENGTH = 0.095;

/** Three short built-in tones with no recorded content. Preview and export can use the same PCM. */
export function clickSoundPcm(id: ClickSoundName, rate: number): Float32Array<ArrayBuffer> {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) throw new RangeError('Invalid click audio sample rate');
  const samples = new Float32Array(Math.floor(rate * LENGTH));
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const attack = Math.min(1, i / (0.001 * rate));
    const release = Math.max(0, (samples.length - i - 1) / (0.018 * rate));
    const env = attack * Math.min(1, release);
    const tone = id === 'soft' ? Math.sin(TAU * 480 * t) * Math.exp(-70 * t)
      : id === 'tap' ? (0.75 * Math.sin(TAU * 920 * t) + 0.25 * Math.sin(TAU * 1370 * t)) * Math.exp(-135 * t)
      : 0.65 * Math.sin(TAU * 2200 * t) * Math.exp(-190 * t) + (t > 0.013
        ? 0.35 * Math.sin(TAU * 1000 * (t - 0.013)) * Math.exp(-180 * (t - 0.013)) : 0);
    samples[i] = 0.45 * env * tone;
  }
  return samples;
}
