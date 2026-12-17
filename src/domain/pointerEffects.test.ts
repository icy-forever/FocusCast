import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { buildCursorTrack } from './cursorTrack';
import type { InputEvent } from './input/events';
import { createDefaultStyle } from './model';
import { buildPointerEffects } from './pointerEffects';
import { createTimeMapper } from './timeMapper';

const frame = { width: 1920, height: 1080 };
const crop = { left: 0.1, right: 0, top: 0, bottom: 0 };
const down = (t: number, x = 0.46): InputEvent => ({ type: 'down', t, x, y: 0.6, button: 'left', outside: false });
const up = (t: number): InputEvent => ({ ...down(t), type: 'up', button: 'left', outside: false, t, x: 0.46, y: 0.6 });
const move = (t: number, x: number, outside = false): InputEvent => ({ type: 'move', t, x, y: 0.6, outside });

function build(events: InputEvent[], cfg: Partial<Parameters<typeof buildPointerEffects>[2]> = {}) {
  const style = createDefaultStyle();
  return buildPointerEffects(events, buildCursorTrack(events, { duration: 12, frameSize: frame, smoothing: style.cursor.smoothing }), {
    style, crop, croppedSize: frame, segments: [], time: createTimeMapper(12, [], []), ...cfg,
  });
}

describe('time-based pointer effects', () => {
  it('uses cropped normalized position, chooses the recorded shape and applies press shrink', () => {
    const effects = build([down(1), up(2), { type: 'cursorShape', t: 0.5, shape: 'hand' }]);
    const hit = effects.at(1);
    expect(hit.cursor?.position).toEqual({ x: 0.39999999999999997, y: 0.6 });
    expect(hit.cursor?.shape).toBe('hand');
    expect(hit.cursor?.size).toBe(1.5);
    expect(effects.at(1.1).cursor?.size).toBeCloseTo(1.5 * 0.85, 10);
    expect(effects.at(2.05).cursor?.size).toBeCloseTo(1.5 * 0.925, 10);
    expect(effects.at(2.11).cursor?.size).toBeCloseTo(1.5, 10);
  });

  it('fades to idle, smoothly wakes, holds tilt at zero after stillness and hides outside', () => {
    const effects = build([move(0, 0.5), move(5, 0.6), move(7, 0.02, true)]);
    expect(effects.at(3.15).cursor?.alpha).toBeCloseTo(0.5, 10);
    expect(effects.at(3.4).cursor).toBeNull();
    expect(effects.at(5.075).cursor?.alpha).toBeCloseTo(0.5, 10);
    expect(effects.at(5.31).cursor?.tilt).toBe(0);
    expect(effects.at(7.05).cursor).toBeNull();
  });

  it('keeps output-time age under speed and skips events inside cuts or cropped away', () => {
    const events = [down(1), down(2.5), down(4, 0.05), down(5.2)];
    const time = createTimeMapper(12, [{ start: 2, end: 3 }], [{ start: 0, end: 2, speed: 2 }]);
    const effects = build(events, { time });
    expect(effects.at(1.4).clicks[0]?.progress).toBeCloseTo(0.5, 10);
    expect(effects.at(2.5).clicks).toHaveLength(0);
    expect(effects.clickedBetween(-Infinity, Infinity).map((c) => c.output)).toEqual([0.5, 3.2]);
  });

  it('fades spotlight at zoom boundaries and when the pointer is hidden', () => {
    const style = createDefaultStyle();
    style.cursor.idleHide.seconds = 10;
    style.spotlight = { enabled: true, scope: 'zoomOnly', feather: 0.4, opacity: 0.6, radius: 0.2 };
    const segments = [{ id: 'z', start: 1, end: 3, scale: 2, focusMode: 'follow', enter: 0.6,
      exit: 0.6, easing: 'linear', origin: 'auto' }] as const;
    const effects = build([move(0, 0.5)], { style, segments });
    expect(effects.at(0.5).spotlight).toBeNull();
    expect(effects.at(1.15).spotlight?.opacity).toBeCloseTo(0.3);
    expect(effects.at(2).spotlight?.opacity).toBe(0.6);
    expect(effects.at(3.15).spotlight?.opacity).toBeCloseTo(0.3);
    expect(effects.at(10.31).spotlight).toBeNull();
  });

  it('queries cursor, clicks and spotlight without changing any later or earlier query', () => {
    assertProperty(fc.property(fc.array(fc.integer({ min: 0, max: 12000 }), { minLength: 1, maxLength: 30 }), (ms) => {
      const timeline = build([move(0, 0.7), down(1), up(1.4), move(2, 0.3), down(4.4), move(5, 0.1, true)]);
      const times = ms.map((t) => t / 1000);
      const expected = new Map([...times].sort((a, b) => a - b).map((t) => [t, timeline.at(t)]));
      for (const t of times) expect(timeline.at(t)).toEqual(expected.get(t));
    }));
  });
});

describe('#25 press pins with a decorated pointer', () => {
  it('wakes on the down event after idle and pins that point even if the log has a same-tick move', () => {
    const effects = build([move(0, .4), down(4, .46), move(4, .7), up(4.25)]);
    expect(effects.at(3.7).cursor).toBeNull();
    const at = effects.at(4);
    expect(at.cursor?.alpha).toBe(1);
    expect(at.cursor?.position.x).toBeCloseTo(.4, 12);
    expect(at.clicks[0]?.position).toEqual(at.cursor?.position);
  });

  it('uses the last down for an irreducible duplicate timestamp without drawing outside capture', () => {
    const actualOutside = { ...down(1, .6), outside: true } as InputEvent;
    const effects = build([down(1, .46), actualOutside, move(1, .7)]);
    expect(effects.at(1).cursor).toBeNull();
    expect(effects.at(1).clicks).toHaveLength(1);
  });

  it('keeps a held press on its shape at a custom amount and respects its up envelope', () => {
    const style = createDefaultStyle();
    style.cursor.style = 'dart';
    style.cursor.size = 3;
    style.cursor.press = .3;
    style.cursor.hotspot = { x: -4.5, y: 2.25 };
    const effects = build([down(1), up(2)], { style });
    expect(effects.at(1.1).cursor?.size).toBeCloseTo(2.1, 10);
    expect(effects.at(1.1).cursor?.appearance).toMatchObject({ glyph: 'dart', hotspot: style.cursor.hotspot });
    expect(effects.at(2.05).cursor?.size).toBeCloseTo(2.55, 10);
    expect(effects.at(2.11).cursor?.size).toBeCloseTo(3, 10);
  });
});
