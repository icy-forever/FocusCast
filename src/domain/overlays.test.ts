import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { InputEvent } from './input/events';
import { createDefaultProject, type Annotation, type LayoutSegment } from './model';
import { annotationsAt, buildKeyTrack, buildWebcamTrack } from './overlays';
import { createTimeMapper } from './timeMapper';

const style = createDefaultProject({ duration: 12, media: { screen: 'media/screen.mp4' },
  inputLogRef: 'events.jsonl', sourceFrame: { width: 1920, height: 1080 } }).style;
const key = (t: number, code: string, ctrl = false): Extract<InputEvent, { type: 'key' }> =>
  ({ type: 'key', t, code, action: 'down', mods: { ctrl, shift: false, alt: false, meta: false } });
const rect = { x: .2, y: .2, w: .3, h: .3 };
const notes: Annotation[] = [
  { id: 'doc', start: 1, end: 4, kind: 'text', anchor: 'source', text: 'notes', rect, color: '#ffd0aa', fontSize: .04 },
  { id: 'mask', start: 1, end: 4, kind: 'redact', anchor: 'source', rect, style: 'mosaic', strength: 1 },
];
const layout: LayoutSegment[] = [
  { id: 'split', start: 1, end: 1.18, layout: 'split' }, { id: 'hide', start: 1.18, end: 3, layout: 'hidden' },
  { id: 'full', start: 4, end: 6, layout: 'fullscreen' },
];

describe('offline overlays', () => {
  it('does not fade redaction, while an ordinary label fades and the endpoint is half-open', () => {
    expect(annotationsAt(notes, 1).map((x) => x.alpha)).toEqual([0, 1]);
    expect(annotationsAt(notes, 1.1)[0]?.alpha).toBeCloseTo(.5);
    expect(annotationsAt(notes, 2).map((x) => x.alpha)).toEqual([1, 1]);
    expect(annotationsAt(notes, 4)).toEqual([]);
  });

  it('groups explicit keys in output time, hides both masked events and masked presentation, and ignores cuts', () => {
    const time = createTimeMapper(10, [{ start: 2, end: 3 }], [{ start: 4, end: 8, speed: 2 }]);
    const events = [key(0.6, 'KeyA'), key(1.2, 'KeyB'), key(2.5, 'KeyC'),
      key(3.1, 'KeyD', true), key(4.1, 'KeyX'), key(4.4, 'KeyY'), key(4.8, 'KeyZ')];
    const hide = [{ start: 4.4, end: 4.6 }];
    const track = buildKeyTrack(events, time, hide, { ...style.keystroke, enabled: true, mode: 'all' });
    expect(track(1.3)?.text).toBe('ab');
    expect(track(2.5)).toBeNull();
    expect(track(3.1)?.text).toBe('Ctrl + D');
    expect(track(4.5)).toBeNull();
    expect(track(4.8)?.text).toBe('xz');
    expect(track(7.8)?.alpha).toBeCloseTo(1);
    expect(track(7.9)?.alpha).toBeCloseTo(.8);
    expect(track(8.6)).toBeNull();
    const shortcuts = buildKeyTrack(events, time, hide, { ...style.keystroke, enabled: true, mode: 'shortcuts' });
    expect(shortcuts(1.3)).toBeNull();
    expect(shortcuts(3.1)?.text).toBe('Ctrl + D');
    expect(buildKeyTrack(events, time, hide, { ...style.keystroke, enabled: false })(3.1)).toBeNull();
  });

  it('handles both an interrupted transition and default layouts for a webcam', () => {
    const webcam = buildWebcamTrack(true, layout, { ...style.webcam, shrinkOnZoom: true });
    const point = (t: number, zoom = 1) => webcam(t, 1920, 1080, zoom);
    expect(point(0)?.rect.w).toBeGreaterThan(0);
    expect(point(0, 2)!.rect.w / point(0)!.rect.w).toBeCloseTo(.6);
    expect(point(1.18 - 1e-8)!.split).toBeCloseTo(point(1.18)!.split, 6);
    expect(point(1.6)).toBeNull();
    expect(point(5)?.rect).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(buildWebcamTrack(false, layout, style.webcam)(5, 1920, 1080, 1)).toBeNull();
  });

  it('always returns the same bounded overlays after seeking in arbitrary order', () => {
    const webcam = buildWebcamTrack(true, layout, style.webcam);
    const frame = (t: number) => ({ webcam: webcam(t, 1920, 1080, 2), annotations: annotationsAt(notes, t) });
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 7000 }), { minLength: 3, maxLength: 50 }), (ticks) => {
      const ordered = [...ticks].sort((a, b) => a - b).map((t) => [t, frame(t / 1000)] as const);
      const expected = new Map(ordered);
      for (const tick of ticks) {
        const next = frame(tick / 1000);
        expect(next).toEqual(expected.get(tick));
        if (next.webcam) {
          expect(next.webcam.rect.x + next.webcam.rect.w).toBeLessThanOrEqual(1 + 1e-10);
          expect(next.webcam.rect.y + next.webcam.rect.h).toBeLessThanOrEqual(1 + 1e-10);
        }
      }
    }), { numRuns: 100, seed: 7345 });
  });
});
