import { describe, expect, it } from 'vitest';
import { clickSoundPcm } from './clickAudio';

describe('synthetic click audio', () => {
  it('offers three short repeatable bounded sounds with zero endpoints', () => {
    const ids = ['soft', 'tap', 'mech'] as const;
    const rendered = ids.map((id) => clickSoundPcm(id, 48000));
    for (const [i, tone] of rendered.entries()) {
      expect(tone.length).toBe(4560);
      expect(Math.abs(tone[0] ?? 1)).toBe(0);
      expect(Math.abs(tone.at(-1) ?? 1)).toBe(0);
      expect(tone.every((n) => Math.abs(n) < 0.5)).toBe(true);
      expect(tone).toEqual(clickSoundPcm(ids[i]!, 48000));
    }
    expect(new Set(rendered.map((v) => v[100])).size).toBe(3);
  });
});
