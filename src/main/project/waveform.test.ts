import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildWavHeader } from '../capture/wav';
import { readWavWaveform } from './waveform';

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
