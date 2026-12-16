import { open } from 'node:fs/promises';
import { parseWavHeader } from '../capture/wav';
import type { TrackWaveform } from '../../shared/preview';

const BINS = 640;
const MAX_SAMPLE_FRAMES = 256;

/** Approximate peak envelope from a bounded number of samples; do not load the whole WAV. */
export async function readWavWaveform(file: string): Promise<TrackWaveform | undefined> {
  if (!file.toLowerCase().endsWith('.wav')) return;
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return;
    const header = Buffer.alloc(Math.min(64 * 1024, stat.size));
    await handle.read(header, 0, header.length, 0);
    const fmt = parseWavHeader(header);
    if (!(fmt.channels > 0 && fmt.channels <= 16 && fmt.sampleRate >= 8_000 && fmt.sampleRate <= 192_000)) return;
    const float = fmt.formatTag === 3 && fmt.bitsPerSample === 32;
    const integer = fmt.formatTag === 1 && fmt.bitsPerSample === 16;
    if (!float && !integer) return;
    const size = fmt.bitsPerSample / 8;
    const stride = fmt.channels * size;
    const frames = Math.floor(Math.min(fmt.dataBytes, stat.size - fmt.dataOffset) / stride);
    if (frames <= 0) return { duration: 0, peaks: [] };
    const bins = Math.min(frames, BINS);
    const peaks = Array<number>(bins).fill(0);
    for (let bin = 0; bin < bins; bin += 16) {
      await Promise.all(Array.from({ length: Math.min(16, bins - bin) }, async (_, offset) => {
        const i = bin + offset;
        const left = Math.floor(i * frames / bins);
        const right = Math.floor((i + 1) * frames / bins);
        const count = Math.min(MAX_SAMPLE_FRAMES, right - left);
        const start = left + Math.floor((right - left - count) / 2);
        const samples = Buffer.alloc(count * stride);
        const read = await handle.read(samples, 0, samples.length, fmt.dataOffset + start * stride);
        let peak = 0;
        for (let at = 0; at + size <= read.bytesRead; at += size) {
          const value = Math.abs(float ? samples.readFloatLE(at) : samples.readInt16LE(at) / 32768);
          if (Number.isFinite(value)) peak = Math.max(peak, value);
        }
        peaks[i] = Math.min(1, peak);
      }));
    }
    return { duration: frames / fmt.sampleRate, peaks };
  } finally { await handle.close(); }
}
