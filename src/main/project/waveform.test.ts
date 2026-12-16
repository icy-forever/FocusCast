import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve as resolvePath } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildWavHeader } from '../capture/wav';
import { readTrackWaveform, readWavWaveform } from './waveform';

it('builds a bounded envelope from local PCM without retaining samples', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'focuscast-waveform-'));
  try {
    const audio = Buffer.alloc(8_000 * 4);
    for (let i = 0; i < 8_000; i++) audio.writeFloatLE(i >= 4000 ? -0.75 : 0.25, i * 4);
    const file = join(dir, 'synthetic.wav');
    await writeFile(file, Buffer.concat([buildWavHeader({ sampleRate: 8_000, channels: 1 }, audio.length), audio]));
    const wave = await readWavWaveform(file);
    expect(wave?.duration).toBe(1);
    expect(wave?.peaks.length).toBe(640);
    expect(wave?.peaks.slice(0, 320).every((n) => n === 0.25)).toBe(true);
    expect(wave?.peaks.slice(320).every((n) => n === 0.75)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it.runIf(process.env['FOCUSCAST_WAVEFORM_SMOKE'] === '1')('produces a local envelope for a synthetic imported AAC track', async () => {
  const command = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), 'focuscast-aac-envelope-'));
  try {
    const binary = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
      ? resolvePath('resources','ffmpeg','ffmpeg.exe') : 'ffmpeg');
    const file = join(dir,'tone.m4a');
    await command(binary, ['-v','error','-nostdin','-f','lavfi','-i',
      'aevalsrc=0.8*sin(2*PI*440*t):s=48000:d=2','-af','afade=t=in:d=2','-c:a','aac',file]);
    const result = await readTrackWaveform(file, async () => binary);
    expect(result?.duration).toBeCloseTo(2, 1);
    expect(Math.max(...(result?.peaks.slice(0,50) ?? [1]))).toBeLessThan(.12);
    expect(Math.max(...(result?.peaks.slice(-100) ?? [0]))).toBeGreaterThan(.16);
  } finally { await rm(dir,{ recursive:true, force:true }); }
});
