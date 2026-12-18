import { describe, expect, it } from 'vitest';
import {
  CURRENT_FORMAT_VERSION,
  DEFAULT_STYLE,
  FOLLOW_SPEED_PRESETS,
  StyleSchema,
  createDefaultProject,
  createDefaultStyle,
  deepEqual,
  parseProject,
  resolveSpring,
  type Annotation,
  type ProjectModel,
} from './model';

function baseProject(): ProjectModel {
  return createDefaultProject({
    media: { screen: 'media/screen.mp4', audioMic: 'media/audio_mic.wav' },
    sourceFrame: { width: 2560, height: 1440 },
    duration: 60,
    inputLogRef: 'events.jsonl',
  });
}

/** A project that uses every kind of timeline item. */
function richProject(): ProjectModel {
  const p = baseProject();
  p.zoomSegments = [
    { id: 'z1', start: 1, end: 4, scale: 2, focusMode: 'follow', enter: 0.6, exit: 0.6, easing: 'easeInOut', origin: 'auto' },
    {
      id: 'z2',
      start: 4,
      end: 8,
      scale: 3,
      focusMode: 'fixed',
      focus: { x: 0.25, y: 0.75 },
      enter: 0.3,
      exit: 0.5,
      easing: 'spring',
      origin: 'manual',
    },
  ];
  p.cutRanges = [{ id: 'c1', start: 10, end: 12 }];
  p.speedRanges = [
    { id: 's2', start: 30, end: 40, speed: 4 },
    { id: 's1', start: 20, end: 30, speed: 0.5 },
  ];
  p.annotations = [
    {
      id: 'a1',
      start: 2,
      end: 5,
      kind: 'text',
      anchor: 'canvas',
      rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.1 },
      text: 'Hello',
      fontSize: 0.04,
      color: '#FFFFFF',
    },
    { id: 'a2', start: 2, end: 5, kind: 'arrow', anchor: 'source', from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, color: '#FF0000', lineWidth: 0.005 },
    { id: 'a3', start: 3, end: 6, kind: 'rect', anchor: 'source', rect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, color: '#00FF0080', lineWidth: 0.003 },
    { id: 'a4', start: 0, end: 60, kind: 'redact', anchor: 'source', rect: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 }, style: 'mosaic', strength: 0.7 },
  ];
  p.layoutSegments = [{ id: 'l1', start: 0, end: 10, layout: 'split' }];
  p.keystrokeHideRanges = [{ start: 15, end: 18 }];
  p.style.background = { type: 'solid', color: '#101010' };
  return p;
}

function annotationOf<K extends Annotation['kind']>(p: ProjectModel, index: number, kind: K): Extract<Annotation, { kind: K }> {
  const annotation = p.annotations[index];
  if (annotation?.kind !== kind) throw new Error(`annotations[${index}] is not a ${kind} annotation`);
  return annotation as Extract<Annotation, { kind: K }>;
}

function errorPaths(input: unknown): string[] {
  const result = parseProject(input);
  return result.ok ? [] : result.errors.map((e) => e.path);
}

describe('defaults', () => {
  it('creates a default project that parses and equals itself after parsing', () => {
    const p = baseProject();
    const result = parseProject(p);
    expect(result.ok).toBe(true);
    if (result.ok) expect(deepEqual(result.project, p)).toBe(true);
    expect(p.formatVersion).toBe(CURRENT_FORMAT_VERSION);
    expect(p.style).toEqual({ ...createDefaultStyle(), background: { type: 'solid', color: '#262421' } });
  });

  it('DEFAULT_STYLE satisfies every bound and keeps the chosen values', () => {
    expect(StyleSchema.safeParse(DEFAULT_STYLE).success).toBe(true);
    expect(DEFAULT_STYLE.aspect).toBe('16:9');
    expect(DEFAULT_STYLE.zoomMode).toBe('whole');
    expect(DEFAULT_STYLE.frame).toEqual({
      padding: 0.08,
      cornerRadius: 0.02,
      shadow: { blur: 0.04, opacity: 0.45, offsetX: 0, offsetY: 0.012 },
    });
    expect(DEFAULT_STYLE.autoZoom).toMatchObject({ mergeGap: 2.5, preRoll: 0.5, postRoll: 2, defaultScale: 2 });
    expect(DEFAULT_STYLE.cameraFollow.deadZone).toBe(0.5);
  });

  it('DEFAULT_STYLE is frozen and projects get independent copies', () => {
    expect(Object.isFrozen(DEFAULT_STYLE.cursor)).toBe(true);
    const a = baseProject();
    const b = baseProject();
    a.style.cursor.size = 3;
    expect(b.style.cursor.size).toBe(1.5);
    expect(DEFAULT_STYLE.cursor.size).toBe(1.5);
  });

  it('uses a given style (default preset hook) without aliasing it', () => {
    const style = createDefaultStyle();
    style.aspect = '9:16';
    const p = createDefaultProject({ media: { screen: 's.mp4' }, sourceFrame: { width: 100, height: 100 }, duration: 1, inputLogRef: 'e', style });
    expect(p.style.aspect).toBe('9:16');
    style.aspect = '1:1';
    expect(p.style.aspect).toBe('9:16');
  });

  it('follow presets are critically damped and custom springs pass through', () => {
    for (const preset of Object.values(FOLLOW_SPEED_PRESETS)) {
      expect(preset.damping).toBeCloseTo(2 * Math.sqrt(preset.stiffness), 12);
    }
    expect(FOLLOW_SPEED_PRESETS.slow.stiffness).toBeLessThan(FOLLOW_SPEED_PRESETS.medium.stiffness);
    expect(FOLLOW_SPEED_PRESETS.medium.stiffness).toBeLessThan(FOLLOW_SPEED_PRESETS.fast.stiffness);
    expect(resolveSpring({ speed: 'fast', custom: { stiffness: 5, damping: 5 } })).toEqual(FOLLOW_SPEED_PRESETS.fast);
    expect(resolveSpring({ speed: 'custom', custom: { stiffness: 5, damping: 7 } })).toEqual({ stiffness: 5, damping: 7 });
  });
});

describe('parseProject', () => {
  it('accepts a project using every item kind and survives a JSON round trip', () => {
    for (const p of [baseProject(), richProject()]) {
      const result = parseProject(JSON.parse(JSON.stringify(p)));
      expect(result).toMatchObject({ ok: true });
      if (result.ok) expect(deepEqual(result.project, p)).toBe(true);
    }
  });

  it('does not mutate the input and returns a fresh copy', () => {
    const p = richProject();
    const snapshot = JSON.parse(JSON.stringify(p));
    const result = parseProject(p);
    expect(p).toEqual(snapshot);
    expect(result.ok && result.project !== p && result.project.style !== p.style).toBe(true);
  });

  it.each<[string, (p: ProjectModel) => void]>([
    ['style.frame.padding', (p) => (p.style.frame.padding = 0.3)],
    ['style.frame.cornerRadius', (p) => (p.style.frame.cornerRadius = -0.01)],
    ['style.cursor.size', (p) => (p.style.cursor.size = 5)],
    ['style.cursor.tilt.maxDeg', (p) => (p.style.cursor.tilt.maxDeg = 31)],
    ['style.spotlight.opacity', (p) => (p.style.spotlight.opacity = Number.NaN)],
    ['style.cameraFollow.deadZone', (p) => (p.style.cameraFollow.deadZone = 0.95)],
    ['style.autoZoom.mergeGap', (p) => (p.style.autoZoom.mergeGap = 0.4)],
    ['style.webcam.size', (p) => (p.style.webcam.size = 0.05)],
    ['style.clickEffect.leftColor', (p) => (p.style.clickEffect.leftColor = 'white')],
    ['crop.left', (p) => (p.crop.left = 0.5)],
    ['audio.micVolume', (p) => (p.audio.micVolume = 2.5)],
    ['sourceFrame.width', (p) => (p.sourceFrame.width = 1920.5)],
    ['zoomSegments[1].scale', (p) => (p.zoomSegments[1]!.scale = 6)],
    ['zoomSegments[0].enter', (p) => (p.zoomSegments[0]!.enter = 0.05)],
    ['speedRanges[0].speed', (p) => (p.speedRanges[0]!.speed = 10)],
    ['annotations[2].rect.w', (p) => (annotationOf(p, 2, 'rect').rect.x = 0.6)],
    ['annotations[3].strength', (p) => (annotationOf(p, 3, 'redact').strength = 2)],
  ])('reports an out-of-range value at %s', (path, mutate) => {
    const p = richProject();
    mutate(p);
    expect(errorPaths(p)).toEqual([path]);
  });

  it('reports a non-positive duration', () => {
    const p = baseProject();
    p.duration = 0;
    expect(errorPaths(p)).toEqual(['duration']);
  });

  it('reports unknown keys and missing fields with their own path', () => {
    const extra = richProject();
    (extra.style.cursor as Record<string, unknown>)['glow'] = true;
    expect(errorPaths(extra)).toEqual(['style.cursor.glow']);

    const missing = richProject() as Partial<ProjectModel>;
    delete missing.inputLogRef;
    expect(errorPaths(missing)).toEqual(['inputLogRef']);
  });

  it('validates gradient stops', () => {
    const p = baseProject();
    p.style.background = {
      type: 'gradient',
      angle: 90,
      stops: [
        { color: '#000000', pos: 0 },
        { color: '#111111', pos: 0.6 },
        { color: '#222222', pos: 0.4 },
      ],
      blur: 0,
    };
    expect(errorPaths(p)).toEqual(['style.background.stops[2].pos']);
    p.style.background.stops = [{ color: '#000000', pos: 0 }];
    expect(errorPaths(p)).toEqual(['style.background.stops']);
  });

  it('reports unsorted, overlapping and too-short zoom segments', () => {
    const unsorted = richProject();
    unsorted.zoomSegments.reverse();
    expect(errorPaths(unsorted)).toEqual(['zoomSegments[1].start']);

    const overlapping = richProject();
    overlapping.zoomSegments[1]!.start = 3.5;
    expect(errorPaths(overlapping)).toEqual(['zoomSegments[1].start']);

    const short = richProject();
    short.zoomSegments[0]!.end = 1.4;
    expect(errorPaths(short)).toEqual(['zoomSegments[0].end']);

    const pastEnd = richProject();
    pastEnd.zoomSegments[1]!.end = 61;
    expect(errorPaths(pastEnd)).toEqual(['zoomSegments[1].end']);
  });

  it('reports overlapping speed ranges in any order, and duplicate ids', () => {
    const overlapping = richProject();
    overlapping.speedRanges[1]!.end = 31; // s1 [20, 31] overlaps s2 [30, 40], which is listed first
    expect(errorPaths(overlapping)).toEqual(['speedRanges[0].start']);

    const duplicate = richProject();
    duplicate.cutRanges[0]!.id = 'z1';
    expect(errorPaths(duplicate)).toEqual(['cutRanges[0].id']);
  });

  it('requires a focus point for fixed zoom segments', () => {
    const p = richProject();
    delete p.zoomSegments[1]!.focus;
    expect(errorPaths(p)).toEqual(['zoomSegments[1].focus']);
  });

  it('allows only text annotations to be canvas-anchored', () => {
    const p = richProject();
    (annotationOf(p, 3, 'redact') as Record<string, unknown>)['anchor'] = 'canvas';
    const result = parseProject(p);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.path)).toEqual(['annotations[3].anchor']);
      expect(result.errors[0]?.message).toMatch(/always anchored to the source frame/);
    }
  });

  it('requires customPos for a custom webcam position', () => {
    const p = baseProject();
    p.style.webcam.position = 'custom';
    expect(errorPaths(p)).toEqual(['style.webcam.customPos']);
    p.style.webcam.customPos = { x: 0.8, y: 0.8 };
    expect(errorPaths(p)).toEqual([]);
  });

  it('rejects newer format versions as unsupported_version', () => {
    const p = { ...baseProject(), formatVersion: CURRENT_FORMAT_VERSION + 1 };
    const result = parseProject(p);
    expect(result).toMatchObject({ ok: false, reason: 'unsupported_version', errors: [{ path: 'formatVersion' }] });
  });

  it('rejects malformed input without throwing', () => {
    for (const input of [null, undefined, 'project', 42, [], {}, { formatVersion: 1.5 }, { formatVersion: '1' }]) {
      const result = parseProject(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('invalid');
    }
    expect(errorPaths({})).toEqual(['formatVersion']);
  });
});
