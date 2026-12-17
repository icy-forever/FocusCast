import { describe, expect, it } from 'vitest';
import { createDefaultProject } from '../../domain/model';
import { deepClone } from '../../domain/util/clone';
import { nextSceneSnapshot } from './editorSnapshots';
import { buildProjectScene } from '../../render/projectScene';
import type { InputEvent } from '../../domain/input/events';
import { applyPointerStylePatch, pickPointerStyle } from '../../domain/pointerAppearance';

function project() {
  return createDefaultProject({ duration: 12, media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl',
    sourceFrame: { width: 1920, height: 1080 } });
}

describe('confirmed cursor size is distinct from scene construction inputs', () => {
  it('holds the same scene identity through cloned commit and undo snapshots', () => {
    const base = project();
    const changed = deepClone(base); changed.style.cursor.size = 3.437;
    expect(nextSceneSnapshot(base, changed)).toBe(base);
    expect(nextSceneSnapshot(base, deepClone(base))).toBe(base);
    changed.style.cursor.smoothing = 35;
    expect(nextSceneSnapshot(base, changed)).toBe(changed);
    const changedTime = deepClone(base); changedTime.cutRanges = [{ id: 'a', start: 1, end: 2 }];
    expect(nextSceneSnapshot(base, changedTime)).toBe(changedTime);
    const changedMix = deepClone(base); changedMix.audio.systemMuted = !base.audio.systemMuted;
    expect(nextSceneSnapshot(base, changedMix)).toBe(changedMix);
  });

  it('uses the exact export result when applying a temporary size, including press response and a cropped hotspot', () => {
    const base = project();
    base.crop = { left: .13, right: .07, top: .08, bottom: .06 };
    const events: InputEvent[] = [
      { type: 'move', t: 0, x: .2, y: .3, outside: false },
      { type: 'down', t: 1, x: .47, y: .38, button: 'left', outside: false },
      { type: 'up', t: 1.2, x: .47, y: .38, button: 'left', outside: false },
    ];
    base.zoomSegments = [{ id: 'z', start: .25, end: 3, scale: 2, enter: .15, exit: .3, easing: 'easeInOut',
      origin: 'manual', focusMode: 'follow' }];
    const sameScene = buildProjectScene(base, events);
    const changed = deepClone(base); changed.style.cursor.size = 3.437;
    const exportScene = buildProjectScene(changed, events);
    for (const t of [1.08, 1, 1.22, .26, 2.7, 1]) {
      const kept = sameScene.frameAt(t, 720, 'export');
      const draft = sameScene.frameAt(t, 720, 'export', 3.437);
      expect(draft).toEqual(exportScene.frameAt(t, 720, 'export'));
      expect(draft.pointer?.cursor?.position).toEqual(kept.pointer?.cursor?.position);
      expect(draft.viewport).toEqual(kept.viewport);
      expect(kept.style.cursor.size).toBe(1.5);
    }
    const hotspot = sameScene.frameAt(1, 1080, 'export', 4).pointer?.cursor?.position;
    expect(hotspot).toBeDefined();
    const error = Math.hypot((hotspot!.x * .8 + .13 - .47) * 1920, (hotspot!.y * .86 + .08 - .38) * 1080);
    expect(error).toBeLessThanOrEqual(1);
  });
});

it('#25 late-bound paint produces exactly the export state; legacy size-only callers still redraw from a structural snapshot', () => {
  const base = project();
  const changed = { ...base, style: applyPointerStylePatch(base.style, {
    cursor: { style: 'ring', fill: '#F35622', stroke: '#211814', shadow: .61, press: .27, hotspot: { x: 1.5, y: -2.5 } },
    clickEffect: { style: 'solid', rightColor: '#FEDCAA', duration: .9 },
  }) };
  expect(nextSceneSnapshot(base, changed, true)).toBe(base);
  expect(nextSceneSnapshot(base, changed)).toBe(changed);
  expect(nextSceneSnapshot(base, { ...changed, style: { ...changed.style, cursor: { ...changed.style.cursor, smoothing: 36 } } }, true))
    .not.toBe(base);
  const events = [{ type: 'down', t: 1.5, x: .68, y: .38, button: 'right', outside: false }] as const;
  const preview = buildProjectScene(base, events);
  const exportScene = buildProjectScene(changed, events);
  for (const t of [0, 1.6, 1.5, 1.6, 3.1, 1.5, 9]) {
    expect(preview.frameAt(t, 1080, 'export', pickPointerStyle(changed.style)))
      .toEqual(exportScene.frameAt(t, 1080, 'export'));
  }
});
