import { describe, expect, it } from 'vitest';
import { createDefaultProject } from '../domain/model';
import { buildProjectScene } from './projectScene';

describe('project preview / export frame plan', () => {
  it('pairs the exact same layout, time and clamped camera with the frame for preview and export', () => {
    const snapshot = createDefaultProject({
      duration: 5, sourceFrame: { width: 1920, height: 1080 },
      media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl',
    });
    snapshot.zoomSegments = [{
      id: 'click', start: 1, end: 4, scale: 2, focusMode: 'follow',
      enter: 0.6, exit: 0.6, easing: 'easeInOut', origin: 'auto',
    }];
    snapshot.cutRanges = [{ id: 'cut', start: 0, end: 1 }];
    snapshot.speedRanges = [{ id: 'speed', start: 1, end: 4, speed: 2 }];
    const scene = buildProjectScene(snapshot, [{ type: 'move', t: 0, x: 0.7, y: 0.3, outside: false }]);
    const t = scene.time.toSource(0.75);
    expect(t).toBe(2.5);
    const a = scene.frameAt(t, 1080, 'preview');
    const b = scene.frameAt(t, 1080, 'export');
    expect(a.viewport).toEqual({ cx: 0.7, cy: 0.3, scale: 2 });
    expect(a).toEqual({ ...b, quality: 'preview' });
    expect(scene.frameAt(t, 480, 'preview').viewport).toEqual(a.viewport);
    snapshot.style.aspect = '1:1';
    snapshot.zoomSegments.length = 0;
    expect(scene.frameAt(t, 1080, 'preview')).toEqual(a);
  });
});
