import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CURRENT_FORMAT_VERSION,
  createDefaultProject,
  createDefaultStyle,
  deepEqual,
  type Annotation,
  type ProjectModel,
  type ZoomSegment,
} from '../../domain/model';
import { assertProperty, fc } from '../../shared/testing/pbt';
import { AUTOSAVE_DELAY_MS } from './autosave';
import { PROJECT_REFS } from './layout';
import {
  createProjectStore,
  nodeProjectFs,
  type ProjectFs,
  type ProjectStoreOptions,
} from './store';

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'focuscast-store-')));
  root = path.join(tmp, 'Projects');
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
});

const FIXED_DATE = new Date(2026, 2, 14, 15, 9, 26);

function storeWith(overrides: Partial<ProjectStoreOptions> = {}) {
  return createProjectStore({ root, now: () => FIXED_DATE, ...overrides });
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function errnoError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

/** A project that uses every kind of edit data Requirement 5.4 lists. */
function sampleProject(): ProjectModel {
  const p = createDefaultProject({
    media: { screen: PROJECT_REFS.screen, audioMic: PROJECT_REFS.audioMic },
    sourceFrame: { width: 2560, height: 1440 },
    duration: 30,
    inputLogRef: PROJECT_REFS.events,
  });
  p.zoomSegments = [
    {
      id: 'z1',
      start: 1,
      end: 4,
      scale: 2,
      focusMode: 'fixed',
      focus: { x: 0.25, y: 0.75 },
      enter: 0.5,
      exit: 0.5,
      easing: 'easeInOut',
      origin: 'manual',
    },
  ];
  p.cutRanges = [{ id: 'c1', start: 10, end: 12 }];
  p.speedRanges = [{ id: 's1', start: 14, end: 18, speed: 2 }];
  p.annotations = [
    {
      id: 'a1',
      start: 2,
      end: 5,
      kind: 'text',
      anchor: 'canvas',
      rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.2 },
      text: 'Hello "world" 你好\n',
      fontSize: 0.05,
      color: '#FFFFFF',
    },
  ];
  p.layoutSegments = [{ id: 'l1', start: 0, end: 5, layout: 'pip' }];
  p.keystrokeHideRanges = [{ start: 20, end: 22 }];
  p.audio = { systemVolume: 0.5, micVolume: 1.5, systemMuted: true, micMuted: false };
  return p;
}

function expectSameProject(actual: ProjectModel, expected: ProjectModel): void {
  if (!deepEqual(actual, expected)) expect(actual).toEqual(expected); // shows a readable diff
  expect(deepEqual(actual, expected)).toBe(true);
}

/** Creates an empty file for every reference in `project`, so `open` finds no missing media. */
async function touchMedia(dir: string, project: ProjectModel): Promise<void> {
  const refs = [project.media.screen, project.media.audioSystem, project.media.audioMic, project.media.webcam, project.inputLogRef];
  for (const ref of refs) {
    if (ref === undefined) continue;
    const file = path.join(dir, ...ref.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '');
  }
}

async function finalizedProject(store = storeWith(), project = sampleProject()) {
  const prepared = await store.create();
  const result = await store.finalize(prepared.projectId, project);
  expect(result).toEqual({ ok: true });
  await touchMedia(prepared.dir, project);
  return { store, prepared, project };
}

describe('create and finalize', () => {
  it('creates the folder layout under the root without a project.json yet', async () => {
    const store = storeWith();
    const prepared = await store.create({ title: 'My demo' });

    expect(path.basename(prepared.dir)).toBe('2026-03-14 15.09.26 My demo');
    expect(path.dirname(prepared.dir)).toBe(await realpath(root));
    expect((await stat(prepared.paths.mediaDir)).isDirectory()).toBe(true);
    expect((await stat(prepared.paths.backupsDir)).isDirectory()).toBe(true);
    expect(prepared.paths.screen).toBe(path.join(prepared.dir, 'media', 'screen.mp4'));
    expect(prepared.paths.events).toBe(path.join(prepared.dir, 'events.jsonl'));
    expect(prepared.refs.screen).toBe('media/screen.mp4');
    expect(await exists(prepared.paths.projectFile)).toBe(false);
    expect(store.getDir(prepared.projectId)).toBe(prepared.dir);
  });

  it('numbers folders that start in the same second', async () => {
    const store = storeWith();
    const first = await store.create();
    const second = await store.create();
    expect(path.basename(first.dir)).toBe('2026-03-14 15.09.26');
    expect(path.basename(second.dir)).toBe('2026-03-14 15.09.26 (2)');
    expect(first.projectId).not.toBe(second.projectId);
  });

  it('writes pretty-printed JSON with formatVersion, and a fresh store restores it exactly', async () => {
    const { prepared, project } = await finalizedProject();
    await writeFile(prepared.paths.screen, 'not really a video');

    const text = await readFile(prepared.paths.projectFile, 'utf8');
    expect(text.startsWith(`{\n  "formatVersion": ${CURRENT_FORMAT_VERSION},\n`)).toBe(true);
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toMatchObject({
      media: { screen: 'media/screen.mp4', audioMic: 'media/audio_mic.wav' },
      inputLogRef: 'events.jsonl',
    });

    const opened = await storeWith().open(prepared.dir);
    if (!opened.ok) throw new Error(`open failed: ${JSON.stringify(opened)}`);
    expect(opened.dir).toBe(prepared.dir);
    expectSameProject(opened.project, project);
  });

  it('refuses an invalid project before writing anything', async () => {
    const store = storeWith();
    const prepared = await store.create();
    const bad = sampleProject();
    bad.zoomSegments[0]!.scale = 10;

    expect(store.update(prepared.projectId, bad)).toMatchObject({
      ok: false,
      reason: 'invalid',
      errors: [{ path: 'zoomSegments[0].scale' }],
    });
    expect(await store.finalize(prepared.projectId, bad)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await exists(prepared.paths.projectFile)).toBe(false);
    expect(await exists(prepared.paths.tmpFile)).toBe(false);
  });

  it('discards a folder that was never finalized, and only such a folder', async () => {
    const store = storeWith();
    const prepared = await store.create();
    await writeFile(prepared.paths.screen, 'partial recording');
    await store.discard(prepared.projectId);
    expect(await exists(prepared.dir)).toBe(false);
    expect(store.getDir(prepared.projectId)).toBeUndefined();

    const { prepared: kept } = await finalizedProject(store);
    await expect(store.discard(kept.projectId)).rejects.toThrow(/never finalized/);
    expect(await exists(kept.paths.projectFile)).toBe(true);
  });

  it('answers unknown project ids without throwing', async () => {
    const store = storeWith();
    const unknown = { ok: false, reason: 'unknown_project' };
    expect(store.update('nope', sampleProject())).toMatchObject(unknown);
    expect(await store.flush('nope')).toMatchObject(unknown);
    expect(await store.close('nope')).toMatchObject(unknown);
  });
});

describe('project-relative media references', () => {
  it.each([
    ['media.screen', (p: ProjectModel, ref: string) => (p.media.screen = ref)],
    ['inputLogRef', (p: ProjectModel, ref: string) => (p.inputLogRef = ref)],
  ] as const)('refuses to write an absolute or escaping %s', async (field, setRef) => {
    const { store, prepared } = await finalizedProject();
    const before = await readFile(prepared.paths.projectFile);

    for (const ref of ['../evil.mp4', 'media/../../evil.mp4', 'C:/evil.mp4', path.join(tmp, 'evil.mp4'), 'media\\screen.mp4']) {
      const p = sampleProject();
      setRef(p, ref);
      const result = await store.save(prepared.projectId, p);
      expect(result, ref).toMatchObject({ ok: false, reason: 'invalid', errors: [{ path: field }] });
    }
    expect(await readFile(prepared.paths.projectFile)).toEqual(before);
  });

  it('refuses to open a project whose references escape the folder, leaving it untouched', async () => {
    const { prepared } = await finalizedProject();
    const data = JSON.parse(await readFile(prepared.paths.projectFile, 'utf8')) as ProjectModel;
    data.media.webcam = '../../../Windows/System32/config/SAM';
    await writeFile(prepared.paths.projectFile, JSON.stringify(data));
    const before = await readFile(prepared.paths.projectFile);

    const opened = await storeWith().open(prepared.dir);
    expect(opened).toMatchObject({ ok: false, reason: 'invalid', errors: [{ path: 'media.webcam' }] });
    expect(await readFile(prepared.paths.projectFile)).toEqual(before);
  });
});

describe('atomic writes', () => {
  it('leaves the previous project.json intact when a write fails midway', async () => {
    let failWrites = false;
    const fs: ProjectFs = {
      ...nodeProjectFs,
      open: async (file, flags) => {
        const handle = await nodeProjectFs.open(file, flags);
        if (!failWrites) return handle;
        return {
          writeFile: async (data, encoding) => {
            await handle.writeFile(data.slice(0, Math.floor(data.length / 2)), encoding);
            throw errnoError('ENOSPC');
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
    };
    const reported: unknown[] = [];
    const store = storeWith({ fs, onSaveError: (_id, error) => reported.push(error) });
    const { prepared, project } = await finalizedProject(store);
    const before = await readFile(prepared.paths.projectFile);

    failWrites = true;
    const changed = { ...project, duration: 31 };
    expect(await store.save(prepared.projectId, changed)).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(await readFile(prepared.paths.projectFile)).toEqual(before);
    expect(await exists(prepared.paths.tmpFile)).toBe(false);
    expect(reported).toHaveLength(1);

    // Closing while the disk still fails keeps the project open with its unsaved data.
    expect(await store.close(prepared.projectId)).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(store.getDir(prepared.projectId)).toBe(prepared.dir);
    expect(await store.open(prepared.dir)).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(store.snapshot(prepared.projectId)?.duration).toBe(31);

    failWrites = false;
    expect(await store.close(prepared.projectId)).toEqual({ ok: true });
    expect(store.getDir(prepared.projectId)).toBeUndefined();
    const reopened = await storeWith().open(prepared.dir);
    expect(reopened.ok && reopened.project.duration).toBe(31);
  });

  it('retries the rename while Windows reports the target as locked', async () => {
    let lockedAttempts = 2;
    let renames = 0;
    const fs: ProjectFs = {
      ...nodeProjectFs,
      rename: async (from, to) => {
        renames++;
        if (lockedAttempts-- > 0) throw errnoError('EPERM');
        return nodeProjectFs.rename(from, to);
      },
    };
    const { prepared, project } = await finalizedProject(storeWith({ fs, atomicWrite: { renameRetryDelayMs: 1 } }));
    expect(renames).toBe(3);
    const opened = await storeWith().open(prepared.dir);
    if (!opened.ok) throw new Error('open failed');
    expectSameProject(opened.project, project);
  });

  it('gives up after the last attempt, keeping the original and removing the temporary file', async () => {
    let locked = false;
    const fs: ProjectFs = {
      ...nodeProjectFs,
      rename: async (from, to) => {
        if (locked) throw errnoError('EBUSY');
        return nodeProjectFs.rename(from, to);
      },
    };
    const store = storeWith({ fs, atomicWrite: { renameAttempts: 3, renameRetryDelayMs: 1 } });
    const { prepared, project } = await finalizedProject(store);
    const before = await readFile(prepared.paths.projectFile);

    locked = true;
    expect(await store.save(prepared.projectId, { ...project, duration: 29 })).toMatchObject({
      ok: false,
      reason: 'write_failed',
    });
    expect(await readFile(prepared.paths.projectFile)).toEqual(before);
    expect(await exists(prepared.paths.tmpFile)).toBe(false);
  });
});

describe('open', () => {
  it('ignores and removes a stale temporary file', async () => {
    const { prepared, project } = await finalizedProject();
    await writeFile(prepared.paths.tmpFile, '{"formatVersion": 1, "trunc');

    const opened = await storeWith().open(prepared.dir);
    if (!opened.ok) throw new Error(`open failed: ${JSON.stringify(opened)}`);
    expectSameProject(opened.project, project);
    expect(await exists(prepared.paths.tmpFile)).toBe(false);
  });

  it('reports a JSON syntax error with line and column and changes nothing on disk', async () => {
    const dir = path.join(root, 'Broken');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'project.json');
    const tmpFile = `${file}.tmp`;
    await writeFile(file, '{\r\n  "formatVersion": 1,\r\n  "media": {\r\n    "screen": "media/screen.mp4",\r\n  }\r\n}\r\n');
    await writeFile(tmpFile, 'leftover');
    const before = await readFile(file);

    const opened = await storeWith().open(dir);
    expect(opened).toMatchObject({ ok: false, reason: 'json_syntax', line: 5, column: 3 });
    expect(await readFile(file)).toEqual(before);
    expect(await readFile(tmpFile, 'utf8')).toBe('leftover');
  });

  it('opens a file saved with a UTF-8 byte order mark', async () => {
    const { prepared, project } = await finalizedProject();
    const text = await readFile(prepared.paths.projectFile, 'utf8');
    await writeFile(prepared.paths.projectFile, `\uFEFF${text}`);
    const opened = await storeWith().open(prepared.dir);
    expect(opened.ok && deepEqual(opened.project, project)).toBe(true);
  });

  it('reports missing folders and missing project.json as not_found', async () => {
    const store = storeWith();
    expect(await store.open(path.join(root, 'missing'))).toMatchObject({ ok: false, reason: 'not_found' });
    const empty = path.join(root, 'Empty');
    await mkdir(empty, { recursive: true });
    expect(await store.open(empty)).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('only opens folders under the root, created by the store, or allowed by main', async () => {
    const { prepared, project } = await finalizedProject();
    const outside = path.join(tmp, 'Elsewhere');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'project.json'), await readFile(prepared.paths.projectFile));
    await touchMedia(outside, project);

    const store = storeWith();
    expect(await store.open(outside)).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(await store.open(root)).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(await store.open('relative/path')).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(await store.open(path.join(root, '..', 'Elsewhere'))).toMatchObject({ ok: false, reason: 'not_allowed' });

    await store.allowDir(outside);
    const opened = await store.open(outside);
    expect(opened.ok && deepEqual(opened.project, project)).toBe(true);

    // A store with another root cannot open this root's projects.
    const elsewhere = createProjectStore({ root: path.join(tmp, 'OtherRoot') });
    expect(await elsewhere.open(prepared.dir)).toMatchObject({ ok: false, reason: 'not_allowed' });
  });

  it('refuses projects from a newer app version and invalid format versions', async () => {
    const { prepared } = await finalizedProject();
    const data = JSON.parse(await readFile(prepared.paths.projectFile, 'utf8')) as Record<string, unknown>;

    await writeFile(prepared.paths.projectFile, JSON.stringify({ ...data, formatVersion: 99 }));
    expect(await storeWith().open(prepared.dir)).toMatchObject({ ok: false, reason: 'unsupported_version' });

    const v0 = { ...data, formatVersion: 0 };
    await writeFile(prepared.paths.projectFile, JSON.stringify(v0));
    expect(await storeWith().open(prepared.dir)).toMatchObject({ ok: false, reason: 'invalid', errors: [{ path: 'formatVersion' }] });
  });

  it('returns the same id for a folder that is already open, with its latest edits', async () => {
    const { store, prepared, project } = await finalizedProject();
    const edited = { ...project, duration: 42 };
    expect(store.update(prepared.projectId, edited)).toEqual({ ok: true });

    const opened = await store.open(prepared.dir);
    expect(opened).toMatchObject({ ok: true, projectId: prepared.projectId });
    expect(opened.ok && opened.project.duration).toBe(42);
  });
});

describe('autosave', () => {
  it('defaults to 2 s after the last change', () => {
    expect(AUTOSAVE_DELAY_MS).toBe(2000);
  });

  it('writes the latest update after the quiet period and flushes on close', async () => {
    const store = storeWith({ autosaveDelayMs: 30 });
    const { prepared, project } = await finalizedProject(store);
    const readDuration = async () =>
      (JSON.parse(await readFile(prepared.paths.projectFile, 'utf8')) as ProjectModel).duration;

    expect(store.update(prepared.projectId, { ...project, duration: 31 })).toEqual({ ok: true });
    expect(store.update(prepared.projectId, { ...project, duration: 32 })).toEqual({ ok: true });
    expect(await readDuration()).toBe(30);
    await vi.waitFor(async () => expect(await readDuration()).toBe(32), { timeout: 2000, interval: 10 });

    // A change right before closing is written by close, not lost.
    const slow = storeWith({ autosaveDelayMs: 60_000 });
    const opened = await slow.open(prepared.dir);
    if (!opened.ok) throw new Error('open failed');
    expect(slow.update(opened.projectId, { ...project, duration: 33 })).toEqual({ ok: true });
    expect(await slow.close(opened.projectId)).toEqual({ ok: true });
    expect(await readDuration()).toBe(33);
  });

  it('copies the data at update time, so later mutations of the caller object are not saved', async () => {
    const { store, prepared, project } = await finalizedProject();
    const edited = sampleProject();
    edited.duration = 50;
    store.update(prepared.projectId, edited);
    edited.duration = 999;
    expect(await store.flush(prepared.projectId)).toEqual({ ok: true });
    const opened = await storeWith().open(prepared.dir);
    expect(opened.ok && opened.project.duration).toBe(50);
    expect(project.duration).toBe(30);
  });
});

// ---------------------------------------------------------------------------------------------
// Round trip over random valid projects (light version; Property 12 is task 4.3)
// ---------------------------------------------------------------------------------------------

const double = (min: number, max: number) => fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
const color = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, '0').toUpperCase()}`);

/** Back-to-back intervals in integer milliseconds: sorted, non-overlapping, each >= minLenMs. */
const intervalsMs = (minLenMs: number, maxLength: number) =>
  fc.array(fc.record({ gap: fc.integer({ min: 0, max: 3000 }), len: fc.integer({ min: minLenMs, max: 8000 }) }), {
    maxLength,
  }).map((items) => {
    let cursor = 0;
    return items.map(({ gap, len }) => {
      const start = cursor + gap;
      cursor = start + len;
      return { start, end: cursor };
    });
  });

/** A range inside [0, durationMs] built from two permille values. */
const rangeWithin = (durationMs: number, a: number, b: number) => {
  const start = Math.floor(((durationMs - 1) * a) / 1000);
  const end = Math.min(durationMs, start + 1 + Math.floor(((durationMs - start) * b) / 1000));
  return { start: start / 1000, end: end / 1000 };
};

const randomProject = fc
  .record({
    zooms: intervalsMs(500, 5),
    zoomProps: fc.array(
      fc.record({
        scale: double(1.1, 5),
        fixed: fc.boolean(),
        focus: fc.record({ x: double(0, 1), y: double(0, 1) }),
        enter: double(0.1, 2),
        exit: double(0.1, 2),
        easing: fc.constantFrom<ZoomSegment['easing']>('linear', 'easeInOut', 'easeOut', 'spring'),
        origin: fc.constantFrom<ZoomSegment['origin']>('auto', 'manual'),
      }),
      { minLength: 5, maxLength: 5 },
    ),
    speeds: intervalsMs(1, 4),
    speedValues: fc.array(double(0.25, 8), { minLength: 4, maxLength: 4 }),
    layouts: intervalsMs(1, 3),
    extraMs: fc.integer({ min: 1, max: 5000 }),
    cuts: fc.array(fc.tuple(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 1000 })), { maxLength: 4 }),
    notes: fc.array(
      fc.record({
        when: fc.tuple(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 1000 })),
        x: fc.integer({ min: 0, max: 900 }),
        y: fc.integer({ min: 0, max: 900 }),
        w: fc.integer({ min: 1, max: 1000 }),
        h: fc.integer({ min: 1, max: 1000 }),
        redact: fc.boolean(),
        text: fc.string({ unit: 'binary', maxLength: 20 }),
        color,
      }),
      { maxLength: 4 },
    ),
    hides: fc.array(fc.tuple(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 1000 })), { maxLength: 3 }),
    sourceFrame: fc.record({ width: fc.integer({ min: 1, max: 8000 }), height: fc.integer({ min: 1, max: 8000 }) }),
    crop: fc.record({ top: double(0, 0.49), bottom: double(0, 0.49), left: double(0, 0.49), right: double(0, 0.49) }),
    audio: fc.record({
      systemVolume: double(0, 2),
      micVolume: double(0, 2),
      systemMuted: fc.boolean(),
      micMuted: fc.boolean(),
    }),
    tracks: fc.record({ audioSystem: fc.boolean(), audioMic: fc.boolean(), webcam: fc.boolean() }),
    style: fc.record({
      aspect: fc.constantFrom<ProjectModel['style']['aspect']>('16:9', '9:16', '1:1', '4:3', 'original'),
      padding: double(0, 0.25),
      cornerRadius: double(0, 0.1),
      cursorSize: double(0.5, 4),
      smoothing: double(0, 100),
      spotlightRadius: double(0.05, 0.4),
      solidBackground: fc.option(color, { nil: undefined }),
    }),
  })
  .map((r): ProjectModel => {
    const lastEnd = Math.max(0, ...[...r.zooms, ...r.speeds, ...r.layouts].map((i) => i.end));
    const durationMs = lastEnd + r.extraMs;
    const style = createDefaultStyle();
    style.aspect = r.style.aspect;
    style.frame.padding = r.style.padding;
    style.frame.cornerRadius = r.style.cornerRadius;
    style.cursor.size = r.style.cursorSize;
    style.cursor.smoothing = r.style.smoothing;
    style.spotlight.radius = r.style.spotlightRadius;
    if (r.style.solidBackground !== undefined) style.background = { type: 'solid', color: r.style.solidBackground };

    const p = createDefaultProject({
      media: {
        screen: PROJECT_REFS.screen,
        ...(r.tracks.audioSystem ? { audioSystem: PROJECT_REFS.audioSystem } : {}),
        ...(r.tracks.audioMic ? { audioMic: PROJECT_REFS.audioMic } : {}),
        ...(r.tracks.webcam ? { webcam: PROJECT_REFS.webcam } : {}),
      },
      sourceFrame: r.sourceFrame,
      duration: durationMs / 1000,
      inputLogRef: PROJECT_REFS.events,
      style,
    });
    p.crop = r.crop;
    p.audio = r.audio;
    p.zoomSegments = r.zooms.map((z, i): ZoomSegment => {
      const props = r.zoomProps[i]!;
      return {
        id: `z${i}`,
        start: z.start / 1000,
        end: z.end / 1000,
        scale: props.scale,
        focusMode: props.fixed ? 'fixed' : 'follow',
        ...(props.fixed ? { focus: props.focus } : {}),
        enter: props.enter,
        exit: props.exit,
        easing: props.easing,
        origin: props.origin,
      };
    });
    p.speedRanges = r.speeds.map((s, i) => ({ id: `s${i}`, start: s.start / 1000, end: s.end / 1000, speed: r.speedValues[i]! }));
    p.layoutSegments = r.layouts.map((l, i) => ({
      id: `l${i}`,
      start: l.start / 1000,
      end: l.end / 1000,
      layout: (['hidden', 'pip', 'fullscreen', 'split'] as const)[i % 4]!,
    }));
    p.cutRanges = r.cuts.map(([a, b], i) => ({ id: `c${i}`, ...rangeWithin(durationMs, a, b) }));
    p.keystrokeHideRanges = r.hides.map(([a, b]) => rangeWithin(durationMs, a, b));
    p.annotations = r.notes.map((n, i): Annotation => {
      const rect = {
        x: n.x / 1000,
        y: n.y / 1000,
        w: Math.max(1, Math.floor(((1000 - n.x) * n.w) / 1000)) / 1000,
        h: Math.max(1, Math.floor(((1000 - n.y) * n.h) / 1000)) / 1000,
      };
      const time = rangeWithin(durationMs, n.when[0], n.when[1]);
      return n.redact
        ? { id: `a${i}`, ...time, kind: 'redact', anchor: 'source', rect, style: 'mosaic', strength: n.x / 900 }
        : { id: `a${i}`, ...time, kind: 'text', anchor: 'source', rect, text: n.text, fontSize: 0.04, color: n.color };
    });
    return p;
  });

describe('round trip', () => {
  it('saving then loading any valid project yields equal data (Requirement 5.5)', async () => {
    const store = storeWith();
    const prepared = await store.create();
    const reader = storeWith();
    // Every track a random project may reference exists, so no open stops at missing media.
    for (const file of [prepared.paths.screen, prepared.paths.audioSystem, prepared.paths.audioMic, prepared.paths.webcam, prepared.paths.events]) {
      await writeFile(file, '');
    }

    await assertProperty(
      fc.asyncProperty(randomProject, async (project) => {
        expect(await store.save(prepared.projectId, project)).toEqual({ ok: true });
        const opened = await reader.open(prepared.dir);
        if (!opened.ok) throw new Error(`open failed: ${JSON.stringify(opened)}`);
        expectSameProject(opened.project, project);
      }),
    );
  });
});
