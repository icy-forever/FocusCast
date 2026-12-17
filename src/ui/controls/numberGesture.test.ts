import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dragNumber, keyNumber, numberGesture } from './numberGesture';

const range = { min: .5, max: 4, step: .01 };

describe('relative number gestures', () => {
  it('preserves a non-quantized project value at rest and after moving back', () => {
    const initial = numberGesture(3.437, 30);
    expect(dragNumber(initial, 30, 100, false, range)).toBe(initial);
    const next = dragNumber(initial, 39, 100, false, range);
    expect(next.value).toBe(3.757);
    expect(dragNumber(next, 30, 100, false, range).value).toBe(3.437);
  });
  it('changes the slope on Shift, not the position', () => {
    const initial = numberGesture(1.5, 0);
    const next = dragNumber(initial, 20, 100, false, range);
    expect(next.value).toBe(2.2);
    expect(dragNumber(next, 20, 100, true, range).value).toBe(2.2);
    expect(dragNumber(next, 30, 100, true, range).value).toBe(2.24);
  });
  it('stays within physical schema bounds for arbitrary pointer moves and direction reversals', () => {
    fc.assert(fc.property(fc.float({ min: .5, max: 4, noNaN: true }), fc.array(fc.tuple(fc.integer(), fc.boolean())),
      (start, moves) => {
        let state = numberGesture(start, 0);
        for (const [x, fine] of moves) {
          const prev = state;
          state = dragNumber(state, x, 136, fine, range);
          expect(state.value).toBeGreaterThanOrEqual(.5);
          expect(state.value).toBeLessThanOrEqual(4);
          expect(state.value).toBeDefined();
          if (x === prev.lastX) expect(state).toBe(prev);
        }
      }), { numRuns: 150 });
  });
  it('exposes native keyboard steps, fine steps and ends without changing an unrelated key', () => {
    expect(keyNumber(3.437, 'ArrowLeft', true, range)).toBe(3.427);
    expect(keyNumber(3.437, 'ArrowUp', false, range)).toBe(3.537);
    expect(keyNumber(3.437, 'End', false, range)).toBe(4);
    expect(keyNumber(3.437, 'Home', false, range)).toBe(.5);
    expect(keyNumber(3.437, 'Escape', false, range)).toBeUndefined();
  });
});
