import { describe, expect, it } from 'vitest';
import { createDefaultProject, parseProject, type Style } from './model';
import { applyPointerStylePatch, DEFAULT_HOTSPOT, framePointerStyle, pointerPresetPatch, resolveCursorAppearance,
  sceneInputStyle } from './pointerAppearance';
import { applyPreset, parsePreset, serializePreset } from './presets';

const project = () => createDefaultProject({ duration: 3, sourceFrame: { width: 640, height: 360 },
  media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl' });
const json = (d: unknown): unknown => JSON.parse(JSON.stringify(d));
const custom = { style: 'ring', size: 3.437, fill: '#F04A25DC', stroke: '#090909', shadow: .68, hotspot: { x: 3.25, y: -5 }, press: .25 } as const;

describe('#25 cursor appearance compatibility', () => {
  it.each(['system', 'windows', 'macos', 'dot'] as const)('retains the %s id and omitted fields through legacy project and preset reads', (style) => {
    const old = project();
    old.style.cursor.style = style;
    old.style.cursor.size = 3.437;
    const loaded = parseProject(json(old));
    expect(loaded).toEqual({ ok: true, project: old });
    const bytes = JSON.stringify({ id: 'legacy', name: '旧版', builtin: false, style: old.style });
    const preset = parsePreset(bytes);
    expect(preset).toMatchObject({ ok: true, preset: { style: { cursor: old.style.cursor } } });
    expect(old.style.cursor).not.toHaveProperty('hotspot');
    expect(resolveCursorAppearance(old.style.cursor, 'arrow').hotspot).toEqual(DEFAULT_HOTSPOT);
    expect(resolveCursorAppearance(old.style.cursor, 'arrow').shadow).toBe(0);
    expect(resolveCursorAppearance(old.style.cursor, 'arrow').fill).toBe(style === 'macos' ? '#18191B' : '#FFFFFF');
  });

  it('strictly validates the new optional data and does not advance the project format', () => {
    const p = project();
    const version = p.formatVersion;
    p.style = applyPointerStylePatch(p.style, { cursor: custom });
    expect(parseProject(json(p))).toEqual({ ok: true, project: p });
    expect(p.formatVersion).toBe(version);
    for (const cursor of [{ ...custom, fill: 'url(example.test)' }, { ...custom, shadow: 1.01 },
      { ...custom, stroke: '#AA' }, { ...custom, press: .41 }, { ...custom, hotspot: { x: 8.25, y: 0 } },
      { ...custom, active: true }]) {
      const style = { ...p.style, cursor: { ...p.style.cursor, ...cursor } };
      expect(parseProject(json({ ...p, style })).ok).toBe(false);
      expect(parsePreset(JSON.stringify({ id: 'bad', name: 'bad', builtin: false, style })).ok).toBe(false);
    }
  });

  it('uses documented shape fallbacks without claiming a real system glyph', () => {
    const p = project();
    for (const shape of ['arrow', 'ibeam', 'hand', 'wait', 'resize'] as const) {
      for (const style of ['macos', 'windows', 'system'] as const) {
        expect(resolveCursorAppearance({ ...p.style.cursor, style }, shape).glyph).toBe(shape);
      }
      expect(resolveCursorAppearance({ ...p.style.cursor, style: 'dart' }, shape).glyph).toBe(shape === 'arrow' ? 'dart' : shape);
      for (const style of ['dot', 'ring'] as const) {
        expect(resolveCursorAppearance({ ...p.style.cursor, style }, shape).glyph).toBe(style);
      }
    }
  });

  it('round-trips a preset and applies it to a separate project without replacing media, audio, or its edit/style outside the pointer', () => {
    const original = project(), target = project();
    original.style = applyPointerStylePatch(original.style, {
      cursor: custom, clickEffect: { style: 'solid', leftColor: '#FDB354', duration: .9 },
    });
    target.media.screen = 'other.mp4';
    target.style.background = { type: 'solid', color: '#000000' };
    target.style.clickEffect.sound = { enabled: true, id: 'mech', volume: .3 };
    target.speedRanges = [{ id: 's', start: 0.75, end: 1.25, speed: 2 }];
    const p = parsePreset(serializePreset({ id: 'shape', name: '环', builtin: false, style: original.style }));
    expect(p.ok).toBe(true);
    if (!p.ok) throw new Error(p.message);
    const complete = applyPreset(target, p.preset);
    expect(complete.style).toEqual(original.style);
    expect(complete.media).toEqual(target.media);
    const reuse = { ...target, style: applyPointerStylePatch(target.style, pointerPresetPatch(p.preset.style, target.style)) };
    expect(reuse.style.cursor).toEqual(original.style.cursor);
    expect(reuse.style.clickEffect).toEqual({ ...original.style.clickEffect, sound: target.style.clickEffect.sound });
    expect(reuse.style.background).toEqual(target.style.background);
    expect(reuse.speedRanges).toEqual(target.speedRanges);
    expect(parseProject(json(reuse))).toEqual({ ok: true, project: reuse });
    const cleared = applyPointerStylePatch(reuse.style, pointerPresetPatch(project().style, target.style));
    expect(cleared.cursor).toEqual(project().style.cursor);
    expect(cleared.cursor).not.toHaveProperty('hotspot');
    expect(cleared.cursor).not.toHaveProperty('fill');
  });

  it('distinguishes draw-only updates from the cursor track, idle envelope and audio', () => {
    const base = project().style;
    const painted = applyPointerStylePatch(base, { cursor: { ...custom, hidden: true, tilt: { enabled: false, maxDeg: 10 },
      idleHide: { enabled: false, seconds: base.cursor.idleHide.seconds }, motionBlur: false },
      clickEffect: { style: 'none', duration: .5 } });
    expect(sceneInputStyle(base, painted)).toEqual(base);
    expect(framePointerStyle(base, painted)).toEqual(painted);
    expect(framePointerStyle(base, undefined)).toBe(base);
    expect(framePointerStyle(base, 2.25).cursor.size).toBe(2.25);
    const structural: Style = { ...base, cursor: { ...base.cursor, smoothing: 95, idleHide: { enabled: false, seconds: 7 } },
      clickEffect: { ...base.clickEffect, sound: { ...base.clickEffect.sound, enabled: true } } };
    expect(sceneInputStyle(base, structural).cursor.smoothing).toBe(95);
    expect(sceneInputStyle(base, structural).cursor.idleHide.seconds).toBe(7);
    expect(sceneInputStyle(base, structural).clickEffect.sound.enabled).toBe(true);
    const draft = framePointerStyle(base, structural);
    expect(draft.cursor.smoothing).toBe(base.cursor.smoothing);
    expect(draft.cursor.idleHide.seconds).toBe(base.cursor.idleHide.seconds);
    expect(draft.clickEffect.sound.enabled).toBe(false);
  });
});
