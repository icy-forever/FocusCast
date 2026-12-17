import { describe, expect, it } from 'vitest';
import { createPreviewQuality } from './previewQuality';

describe('preview resolution fallback', () => {
  it('drops tiers for sustained low presentation cadence even when the JS draw is fast', () => {
    const q=createPreviewQuality();
    expect([30, 130, 230, 330].flatMap(t=>q.observe(t,2,30)??[])).toEqual([720]);
    expect([430, 530, 630].flatMap(t=>q.observe(t,2,30)??[])).toEqual([480]);
    expect(q.shortEdge).toBe(480);
  });
  it('does not penalize a deliberately slowed video, an outlier, or pause/seek gaps', () => {
    const q=createPreviewQuality();
    for(let t=40;t<1500;t+=100)expect(q.observe(t,1,15)).toBeUndefined();
    q.resetCadence();
    expect(q.observe(10000,2,30)).toBeUndefined();
    expect(q.observe(11000,2,30)).toBeUndefined();
    for(let t=11032;t<12000;t+=32)expect(q.observe(t,2,30)).toBeUndefined();
    expect(q.shortEdge).toBe(1080);
  });
  it('preserves the existing fallback for expensive drawing', () => {
    const q=createPreviewQuality();
    for(let i=1;i<8;i++)expect(q.observe(i*32,31,30)).toBeUndefined();
    expect(q.observe(256,31,30)).toBe(720);
  });
});
