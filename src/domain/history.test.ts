import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { createHistory } from './history';

describe('per-project edit history', () => {
  it('isolates snapshots, drops future only on a real edit, and leaves independent projects alone', () => {
    const input = { track: [{ value: 0 }] };
    const first = createHistory(input);
    const second = createHistory(input);
    input.track[0]!.value = 1;
    expect(first.read().track[0]!.value).toBe(0);
    first.commit(input);
    input.track[0]!.value = 2;
    expect(first.read().track[0]!.value).toBe(1);
    expect(first.undo()).toBe(true);
    first.read().track[0]!.value = 99;
    expect(first.commit({ track: [{ value: 0 }] })).toBe(false);
    expect(first.canRedo).toBe(true);
    first.commit(input);
    expect(first.canRedo).toBe(false);
    expect(second.read().track[0]!.value).toBe(0);
  });

  it('keeps the latest 100 edits when the history fills', () => {
    const history = createHistory(0);
    for (let i = 1; i <= 120; i++) history.commit(i);
    for (let i = 0; i < 100; i++) expect(history.undo()).toBe(true);
    expect(history.undo()).toBe(false);
    expect(history.read()).toBe(20);
  });

  it('Property 14: every stored state is restored exactly in both directions', () => {
    const snapshot = fc.record({ volume: fc.integer({ max: 200, min: 0 }), zoom: fc.array(fc.integer()) });
    assertProperty(fc.property(fc.array(snapshot, { minLength: 1, maxLength: 40 }), ([first, ...rest]) => {
      const history = createHistory(first!);
      const states = [first!];
      for (const edit of rest) { if (history.commit(edit)) states.push(edit); }
      for (const past of states.slice(0, -1).toReversed()) {
        expect(history.undo()).toBe(true);
        expect(history.read()).toEqual(past);
      }
      for (const future of states.slice(1)) {
        expect(history.redo()).toBe(true);
        expect(history.read()).toEqual(future);
      }
    }));
  });
});
