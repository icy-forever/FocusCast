import { describe, expect, it } from 'vitest';
import { CONTACT_SHADOW, MIN_SHADOW_SIGMA_PX, shadowLayers } from './shadow';

describe('shadowLayers', () => {
  it('adds a contact shadow at 35% opacity, 25% blur and 30% offset of the main shadow', () => {
    const [main, contact] = shadowLayers({ blurPx: 43.2, offsetXPx: 0, offsetYPx: 12.96, opacity: 0.45 });
    expect(main).toEqual({ offsetX: 0, offsetY: 12.96, sigma: 21.6, opacity: 0.45 });
    expect(contact?.opacity).toBeCloseTo(0.45 * CONTACT_SHADOW.opacity, 12);
    expect(contact?.sigma).toBeCloseTo((43.2 * CONTACT_SHADOW.blur) / 2, 12);
    expect(contact?.offsetY).toBeCloseTo(12.96 * CONTACT_SHADOW.offset, 12);
  });

  it('draws nothing at opacity 0', () => {
    expect(shadowLayers({ blurPx: 40, offsetXPx: 5, offsetYPx: 5, opacity: 0 })).toEqual([]);
  });

  it('keeps σ finite for blur 0', () => {
    const layers = shadowLayers({ blurPx: 0, offsetXPx: 0, offsetYPx: 0, opacity: 1 });
    expect(layers.map((l) => l.sigma)).toEqual([MIN_SHADOW_SIGMA_PX, MIN_SHADOW_SIGMA_PX]);
  });
});
