import { describe, expect, it } from 'vitest';
import type { InputEvent } from '../../domain/input/events';
import { summarizeEvents } from './probeStats';

describe('summarizeEvents', () => {
  it('summarizes an empty log', () => {
    const stats = summarizeEvents([]);
    expect(stats.total).toBe(0);
    expect(stats.firstT).toBeNull();
    expect(stats.activeMoveRateHz).toBe(0);
    expect(stats.overallMoveRateHz).toBe(0);
  });

  it('measures the move rate inside bursts and counts the other events', () => {
    const events: InputEvent[] = [{ t: 0, type: 'cursorShape', shape: 'arrow' }];
    // Burst 1: 125 Hz for 0.4 s; pause; burst 2: 125 Hz for 0.4 s.
    for (let i = 0; i <= 50; i++) events.push({ t: i * 0.008, type: 'move', x: i / 100, y: 0, outside: false });
    for (let i = 0; i <= 50; i++) events.push({ t: 2 + i * 0.008, type: 'move', x: i / 100, y: 1.2, outside: true });
    events.push(
      { t: 2.5, type: 'down', button: 'left', x: 0, y: 0, outside: false },
      { t: 2.6, type: 'up', button: 'left', x: 0, y: 0, outside: false },
      { t: 2.7, type: 'wheel', dx: 0, dy: 2, x: 0, y: 0, outside: false },
      { t: 2.8, type: 'wheel', dx: 1, dy: 0, x: 0, y: 0, outside: false },
      { t: 2.9, type: 'cursorShape', shape: 'ibeam' },
      { t: 3.0, type: 'cursorShape', shape: 'arrow' },
      { t: 3.1, type: 'key', action: 'down', code: 'F24', mods: { ctrl: true, alt: false, shift: false, meta: false } },
    );
    const stats = summarizeEvents(events);
    expect(stats.byType.move).toBe(102);
    expect(stats.activeMoveRateHz).toBeCloseTo(125, 6);
    expect(stats.maxActiveMoveGapS).toBeCloseTo(0.008, 9);
    expect(stats.overallMoveRateHz).toBeCloseTo(102 / 3.1, 6);
    expect(stats.buttons).toEqual({ 'left:down': 1, 'left:up': 1 });
    expect(stats.wheel).toEqual({ dx: 1, dy: 2, events: 2 });
    expect(stats.shapes).toEqual(['arrow', 'ibeam']);
    expect(stats.keyCodes).toEqual(['F24']);
    expect(stats.outsideEvents).toBe(51);
    expect(stats.firstT).toBe(0);
    expect(stats.lastT).toBe(3.1);
  });
});
