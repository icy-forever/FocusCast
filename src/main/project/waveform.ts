import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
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

const run = promisify(execFile);
const PULSE_RATE = 400;

/**
 * Imported AAC/M4A can stay compressed on disk. Decode a bounded mono envelope locally;
 * absolute-value before downsampling avoids erasing alternating high-frequency samples.
 */
export async function readTrackWaveform(file: string, getFfmpeg?: () => Promise<string>): Promise<TrackWaveform | undefined> {
  if (/\.wav$/i.test(file)) return readWavWaveform(file);
  if (!/\.m4a$/i.test(file) || !getFfmpeg) return;
  try {
    const ffmpeg = await getFfmpeg();
    const { stdout } = await run(ffmpeg, ['-v','error','-nostdin','-protocol_whitelist','file,pipe','-f','mov',
      '-i',file,'-map','0:a:0','-vn','-af','aeval=abs(val(0)),aresample=400','-ac','1','-ar',String(PULSE_RATE),
      '-c:a','pcm_f32le','-f','f32le','pipe:1'], { windowsHide:true, encoding:'buffer', timeout:5000, maxBuffer:8*1024*1024 });
    const bytes = Buffer.from(stdout);
    const ns = Math.floor(bytes.length / 4);
    const bins = Math.min(BINS, ns);
    if (bins === 0) return;
    const peaks = new Array<number>(bins).fill(0);
    for (let i = 0; i < ns; i++) {
      const at = Math.min(bins - 1, Math.floor(i / ns * bins));
      const sample = bytes.readFloatLE(i * 4);
      if (Number.isFinite(sample)) peaks[at] = Math.max(peaks[at]!, Math.min(1, Math.max(0, sample)));
    }
    return { duration: ns / PULSE_RATE, peaks };
  } catch { return; }
}
