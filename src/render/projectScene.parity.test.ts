import { expect, it } from 'vitest';
import type { InputEvent } from '../domain/input/events';
import { createDefaultProject } from '../domain/model';
import { assertProperty, fc } from '../shared/testing/pbt';
import { seekSource } from '../ui/project/previewTransport';
import { buildProjectScene } from './projectScene';

it('computes the same full-quality frame at preview and export times despite seek order (Property 19)', () => {
  assertProperty(fc.property(fc.record({
    x: fc.integer({ min: 11, max: 89 }), y: fc.integer({ min: 11, max: 89 }),
    portrait: fc.boolean(), fps: fc.constantFrom(30, 60), edge: fc.constantFrom(720, 1080, 2160),
    rate: fc.constantFrom(0.5, 2, 4), webcam: fc.boolean(),
    frames: fc.array(fc.integer({ min: 0, max: 110 }), { minLength: 5, maxLength: 12 }),
  }), (c) => {
    const p = createDefaultProject({ duration: 5, sourceFrame: { width: 320, height: 180 },
      inputLogRef: 'events.jsonl', media: { screen: 'media/screen.mp4', ...(c.webcam ? { webcam: 'media/webcam.mp4' } : {}) } });
    p.style.aspect = c.portrait ? '9:16' : '16:9';
    p.style.spotlight.enabled = true; p.style.keystroke.enabled = true;
    p.cutRanges = [{ id: 'c1', start: .7, end: 1.2 }, { id: 'c2', start: 3.25, end: 3.5 }];
    p.speedRanges = [{ id: 'v', start: 1.2, end: 2.5, speed: c.rate }];
    p.zoomSegments = [{ id: 'z', start: .8, end: 3.7, focusMode: 'follow', scale: 2.45, easing: 'spring', enter: .5, exit: .45, origin: 'manual' }];
    p.annotations = [{ id: 'p', start: .32, end: 1.6, kind: 'redact', anchor: 'source', strength: .6, style: 'mosaic',
      rect: { x: .3, y: .3, w: .55, h: .32 } }];
    p.layoutSegments = [{ id: 'l', start: .7, end: 3.2, layout: 'split' }];
    const x = c.x / 100, y = c.y / 100;
    const events: InputEvent[] = [
      { type: 'move', t: 0, x: .2, y: .3, outside: false },
      { type: 'move', t: .8, x, y, outside: false },
      { type: 'down', t: 1.45, x, y, button: 'left', outside: false },
      { type: 'up', t: 1.66, x, y, button: 'left', outside: false },
    ];
    const keys: Extract<InputEvent, { type: 'key' }>[] = [{
      type: 'key', t: 1.36, code: 'KeyZ', action: 'down', mods: { ctrl: true, alt: false, shift: false, meta: false },
    }];
    const exportScene = buildProjectScene(p, events, keys);
    const previewScene = buildProjectScene(p, events, keys);
    const expected = new Map([...c.frames].sort((a, b) => a - b)
      .filter((i) => i / c.fps < exportScene.time.totalOutput())
      .map((i) => [i, exportScene.frameAt(exportScene.time.toSource(i / c.fps), c.edge, 'export')]));
    for (const i of c.frames) {
      if (!expected.has(i)) continue;
      const time = seekSource(previewScene.time, i / c.fps);
      expect(previewScene.frameAt(time, c.edge, 'export')).toEqual(expected.get(i));
    }
  }));
});
