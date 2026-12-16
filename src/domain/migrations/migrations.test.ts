import { describe, expect, it } from 'vitest';
import { CURRENT_FORMAT_VERSION, createDefaultProject, deepEqual, type ProjectModel } from '../model';
import { deepFreeze } from '../util/clone';
import {
  MIGRATIONS,
  migrateToCurrent,
  migrationRegistryProblems,
  planMigrations,
  sniffFormatVersion,
  type Migration,
} from './index';

// Fake history for the tests before reaching the current format:
//   v-1: flat fields `screenFile`, `logFile`, `size: [w, h]`, `length`.
//   v0:  current field names, but no edit data or style yet.
//   current: the latest format.
interface V0 {
  formatVersion: 0;
  media: { screen: string };
  sourceFrame: { width: number; height: number };
  duration: number;
  inputLogRef: string;
}

const vMinus1ToV0: Migration = {
  from: -1,
  to: 0,
  migrate(raw) {
    const r = raw as { screenFile: string; logFile: string; size: [number, number]; length: number };
    const out: V0 = {
      formatVersion: 0,
      media: { screen: r.screenFile },
      sourceFrame: { width: r.size[0], height: r.size[1] },
      duration: r.length,
      inputLogRef: r.logFile,
    };
    return out;
  },
};

const v0ToV1: Migration = {
  from: 0,
  to: CURRENT_FORMAT_VERSION,
  migrate(raw) {
    const r = raw as V0;
    return createDefaultProject({
      media: r.media,
      sourceFrame: r.sourceFrame,
      duration: r.duration,
      inputLogRef: r.inputLogRef,
    });
  },
};

const FAKE_CHAIN = [v0ToV1, vMinus1ToV0]; // registry order does not matter

const vMinus1 = () => ({
  formatVersion: -1,
  screenFile: 'media/screen.mp4',
  logFile: 'events.jsonl',
  size: [2560, 1440],
  length: 12.5,
});

const expectedV1 = (): ProjectModel =>
  createDefaultProject({
    media: { screen: 'media/screen.mp4' },
    sourceFrame: { width: 2560, height: 1440 },
    duration: 12.5,
    inputLogRef: 'events.jsonl',
  });

describe('migrateToCurrent', () => {
  it('applies the whole chain in order and validates the result (Requirement 5.7)', () => {
    const result = migrateToCurrent(vMinus1(), FAKE_CHAIN);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.fromVersion).toBe(-1);
    expect(result.applied).toEqual([0, CURRENT_FORMAT_VERSION]);
    expect(deepEqual(result.project, expectedV1())).toBe(true);
  });

  it('starts the chain at the version found in the data', () => {
    const v0: V0 = {
      formatVersion: 0,
      media: { screen: 'media/screen.mp4' },
      sourceFrame: { width: 2560, height: 1440 },
      duration: 12.5,
      inputLogRef: 'events.jsonl',
    };
    const result = migrateToCurrent(v0, FAKE_CHAIN);
    expect(result).toMatchObject({ ok: true, fromVersion: 0, applied: [CURRENT_FORMAT_VERSION] });
  });

  it('opens the original released shape without changing edit content', () => {
    const { videoSplits, ...rest } = expectedV1();
    const legacy = { ...rest, formatVersion: 1 };
    const result = migrateToCurrent(legacy);
    expect(result).toMatchObject({ ok: true, fromVersion: 1, applied: [CURRENT_FORMAT_VERSION] });
    expect(result.ok && result.project).toEqual({ ...legacy, formatVersion: CURRENT_FORMAT_VERSION, videoSplits });
    expect(legacy).not.toHaveProperty('videoSplits');
  });

  it('passes current-version data straight to validation', () => {
    const project = expectedV1();
    const result = migrateToCurrent(project, FAKE_CHAIN);
    expect(result).toMatchObject({ ok: true, fromVersion: CURRENT_FORMAT_VERSION, applied: [] });
    expect(result.ok && result.project).not.toBe(project);
  });

  it('never mutates the input, even when a migration mutates its argument', () => {
    const mutating: Migration = {
      from: 0,
      to: CURRENT_FORMAT_VERSION,
      migrate(raw) {
        const r = raw as Omit<V0, 'inputLogRef'> & { inputLogRef?: string };
        r.media.screen = 'changed.mp4';
        delete r.inputLogRef;
        return v0ToV1.migrate({ ...r, inputLogRef: 'events.jsonl' });
      },
    };
    const input = deepFreeze(vMinus1());
    const result = migrateToCurrent(input, [vMinus1ToV0, mutating]);
    expect(result.ok).toBe(true);
    expect(input).toEqual(vMinus1());

    // Without freezing: still untouched.
    const v0 = { formatVersion: 0, media: { screen: 'media/screen.mp4' }, sourceFrame: { width: 1, height: 1 }, duration: 1, inputLogRef: 'events.jsonl' };
    const before = JSON.stringify(v0);
    migrateToCurrent(v0, [mutating]);
    expect(JSON.stringify(v0)).toBe(before);
  });

  it('refuses data from a newer app (Requirement 5.8)', () => {
    const result = migrateToCurrent({ ...expectedV1(), formatVersion: CURRENT_FORMAT_VERSION + 1 }, FAKE_CHAIN);
    expect(result).toMatchObject({
      ok: false,
      reason: 'unsupported_version',
      fromVersion: CURRENT_FORMAT_VERSION + 1,
      errors: [{ path: 'formatVersion' }],
    });
    expect(!result.ok && result.errors[0]?.message).toMatch(/upgrade FocusCast/);
  });

  it('reports versions older than every migration as having no path', () => {
    expect(migrateToCurrent({ ...vMinus1(), formatVersion: -2 }, FAKE_CHAIN)).toMatchObject({
      ok: false,
      reason: 'no_path',
      fromVersion: -2,
    });
    // Production begins at 1, before the first historical recording format.
    expect(migrateToCurrent(vMinus1())).toMatchObject({ ok: false, reason: 'no_path' });
  });

  it('reports missing or malformed versions and non-objects', () => {
    expect(migrateToCurrent({ media: {} }, FAKE_CHAIN)).toMatchObject({ ok: false, reason: 'missing_version' });
    expect(migrateToCurrent({ formatVersion: '1' }, FAKE_CHAIN)).toMatchObject({ ok: false, reason: 'missing_version' });
    expect(migrateToCurrent({ formatVersion: 0.5 }, FAKE_CHAIN)).toMatchObject({ ok: false, reason: 'missing_version' });
    for (const value of [null, [], 'project', 3]) {
      expect(migrateToCurrent(value, FAKE_CHAIN)).toMatchObject({ ok: false, reason: 'invalid' });
    }
  });

  it('reports a migration that throws or produces the wrong version', () => {
    const throwing: Migration = { from: 0, to: CURRENT_FORMAT_VERSION, migrate: () => { throw new Error('boom'); } };
    const wrongVersion: Migration = { from: 0, to: CURRENT_FORMAT_VERSION, migrate: (raw) => ({ ...(raw as object), formatVersion: 0 }) };
    const v0 = { formatVersion: 0 };
    expect(migrateToCurrent(v0, [throwing])).toMatchObject({
      ok: false,
      reason: 'migration_failed',
      fromVersion: 0,
      errors: [{ message: expect.stringMatching(/boom/) }],
    });
    expect(migrateToCurrent(v0, [wrongVersion])).toMatchObject({ ok: false, reason: 'migration_failed' });
  });

  it('reports migrated data that does not match the current format with field paths', () => {
    const sloppy: Migration = { from: 0, to: CURRENT_FORMAT_VERSION, migrate: () => ({ ...expectedV1(), duration: -1 }) };
    expect(migrateToCurrent({ formatVersion: 0 }, [sloppy])).toMatchObject({
      ok: false,
      reason: 'invalid',
      fromVersion: 0,
      errors: [{ path: 'duration' }],
    });
  });
});

describe('planMigrations', () => {
  it('follows the chain and rejects gaps, loops and overshoots', () => {
    expect(planMigrations(-1, CURRENT_FORMAT_VERSION, FAKE_CHAIN)).toEqual([vMinus1ToV0, v0ToV1]);
    expect(planMigrations(1, 1, FAKE_CHAIN)).toEqual([]);
    expect(planMigrations(-1, 1, [vMinus1ToV0])).toBeUndefined();
    expect(planMigrations(0, 1, [{ from: 0, to: 0, migrate: (r) => r }])).toBeUndefined();
    expect(planMigrations(0, 1, [{ from: 0, to: 2, migrate: (r) => r }])).toBeUndefined();
  });
});

describe('registry', () => {
  it('the production registry is a valid chain ending at the current version', () => {
    expect(migrationRegistryProblems(MIGRATIONS)).toEqual([]);
    for (const m of MIGRATIONS) expect(planMigrations(m.from, CURRENT_FORMAT_VERSION)).toBeDefined();
  });

  it('flags broken registries', () => {
    const noop = (r: unknown) => r;
    expect(migrationRegistryProblems(FAKE_CHAIN, CURRENT_FORMAT_VERSION)).toEqual([]);
    expect(
      migrationRegistryProblems(
        [
          { from: 0, to: 0, migrate: noop },
          { from: 0, to: 1, migrate: noop },
          { from: 1, to: 3, migrate: noop },
        ],
        2,
      ),
    ).toHaveLength(3);
  });
});

describe('sniffFormatVersion', () => {
  it('reads integer versions only', () => {
    expect(sniffFormatVersion({ formatVersion: 3 })).toBe(3);
    expect(sniffFormatVersion({ formatVersion: -1 })).toBe(-1);
    expect(sniffFormatVersion({ formatVersion: 1.5 })).toBeUndefined();
    expect(sniffFormatVersion({})).toBeUndefined();
    expect(sniffFormatVersion([1])).toBeUndefined();
  });
});
