import { describe, expect, it } from 'vitest';
import { assertProperty, fc, PBT_RUNS } from './pbt';

describe('property-based testing setup', () => {
  it('installs 100 runs as the fast-check global default', () => {
    expect(PBT_RUNS).toBe(100);
    expect(fc.readConfigureGlobal().numRuns).toBe(PBT_RUNS);
  });

  it('runs each property at least PBT_RUNS times, even if fewer are requested', () => {
    let runs = 0;
    assertProperty(
      fc.property(fc.integer(), () => {
        runs += 1;
      }),
      { numRuns: 10 },
    );
    expect(runs).toBe(PBT_RUNS);
  });

  it('sample property: integer addition is commutative', () => {
    assertProperty(fc.property(fc.integer(), fc.integer(), (a, b) => a + b === b + a));
  });

  it('supports async properties', async () => {
    await assertProperty(
      fc.asyncProperty(fc.string(), async (s) => {
        expect(await Promise.resolve(s.length)).toBe(s.length);
      }),
    );
  });
});
