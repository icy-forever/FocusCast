/**
 * Opening old, newer, broken and incomplete projects (Requirements 5.7 to 5.10).
 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_FORMAT_VERSION, createDefaultProject, deepEqual, type ProjectModel } from '../../domain/model';
import type { Migration } from '../../domain/migrations';
import type { PendingMediaResult, ProjectMissingMedia, ProjectOpenResult } from '../../shared/project';
import { backupFileName, createProjectStore, nodeProjectFs, type ProjectFs, type ProjectStoreOptions } from './store';

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'focuscast-open-')));
  root = path.join(tmp, 'Projects');
  await mkdir(root, { recursive: true });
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

function v1Project(media: ProjectModel['media'] = { screen: 'media/screen.mp4' }): ProjectModel {
  return createDefaultProject({
    media,
    sourceFrame: { width: 2560, height: 1440 },
    duration: 12.5,
    inputLogRef: 'events.jsonl',
  });
}

/** Writes `<root>/<name>/project.json` plus empty files for the listed project-relative paths. */
async function projectFolder(name: string, data: unknown, files: readonly string[]): Promise<{ dir: string; file: string }> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'project.json');
  await writeFile(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  for (const ref of files) {
    const target = path.join(dir, ...ref.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `content of ${ref}`);
  }
  return { dir, file };
}

function expectPending(result: ProjectOpenResult): ProjectMissingMedia {
  if (result.ok || result.reason !== 'missing_media') throw new Error(`expected missing_media, got ${JSON.stringify(result)}`);
  return result;
}

function expectState(result: PendingMediaResult): ProjectMissingMedia {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result.state;
}

// Fake format history, as in src/domain/migrations/migrations.test.ts: v-1 used flat fields.
const FAKE_CHAIN: Migration[] = [
  {
    from: -1,
    to: 0,
    migrate: (raw) => {
      const r = raw as { screenFile: string; logFile: string; size: [number, number]; length: number };
      return {
        formatVersion: 0,
        media: { screen: r.screenFile },
        sourceFrame: { width: r.size[0], height: r.size[1] },
        duration: r.length,
        inputLogRef: r.logFile,
      };
    },
  },
  {
    from: 0,
    to: CURRENT_FORMAT_VERSION,
    migrate: (raw) => createDefaultProject(raw as Parameters<typeof createDefaultProject>[0]),
  },
];

const V_MINUS_1 = { formatVersion: -1, screenFile: 'media/screen.mp4', logFile: 'events.jsonl', size: [2560, 1440], length: 12.5 };
const MEDIA_FILES = ['media/screen.mp4', 'events.jsonl'];

describe('migration (Requirement 5.7)', () => {
  it('backs up the original, writes the migrated project and opens it', async () => {
    const { dir, file } = await projectFolder('Old', V_MINUS_1, MEDIA_FILES);
    const original = await readFile(file);

    const opened = await storeWith({ migrations: FAKE_CHAIN }).open(dir);
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    expect(deepEqual(opened.project, v1Project())).toBe(true);

    const backup = path.join(dir, 'backups', 'project.v-1.20260314-150926.json');
    expect(await readFile(backup)).toEqual(original);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ formatVersion: CURRENT_FORMAT_VERSION, inputLogRef: 'events.jsonl' });
    expect(await exists(`${file}.tmp`)).toBe(false);

    // Opening again needs no migration and makes no second backup.
    const again = await storeWith({ migrations: FAKE_CHAIN }).open(dir);
    expect(again.ok).toBe(true);
    expect(await readdir(path.join(dir, 'backups'))).toEqual(['project.v-1.20260314-150926.json']);
  });

  it('copies the backup before it starts writing project.json', async () => {
    const { dir } = await projectFolder('Order', V_MINUS_1, MEDIA_FILES);
    const log: string[] = [];
    const fs: ProjectFs = {
      ...nodeProjectFs,
      copyFile: async (from, to, options) => {
        log.push(`copy ${path.basename(from)} -> ${path.basename(path.dirname(to))}`);
        return nodeProjectFs.copyFile(from, to, options);
      },
      open: async (file, flags) => {
        log.push(`open ${path.basename(file)}`);
        return nodeProjectFs.open(file, flags);
      },
      rename: async (from, to) => {
        log.push(`rename ${path.basename(from)} -> ${path.basename(to)}`);
        return nodeProjectFs.rename(from, to);
      },
    };
    expect((await storeWith({ fs, migrations: FAKE_CHAIN }).open(dir)).ok).toBe(true);
    expect(log).toEqual(['copy project.json -> backups', 'open project.json.tmp', 'rename project.json.tmp -> project.json']);
  });

  it('leaves the original untouched and opens nothing when the backup fails', async () => {
    const { dir, file } = await projectFolder('NoBackup', V_MINUS_1, MEDIA_FILES);
    const original = await readFile(file);
    let writes = 0;
    const fs: ProjectFs = {
      ...nodeProjectFs,
      copyFile: async () => {
        throw errnoError('EACCES');
      },
      open: async (target, flags) => {
        writes++;
        return nodeProjectFs.open(target, flags);
      },
    };

    const opened = await storeWith({ fs, migrations: FAKE_CHAIN }).open(dir);
    expect(opened).toMatchObject({ ok: false, reason: 'write_failed', errors: [{ path: 'project.json' }] });
    expect(writes).toBe(0);
    expect(await readFile(file)).toEqual(original);
    expect(await readdir(path.join(dir, 'backups'))).toEqual([]);
  });

  it('numbers backups made in the same second', () => {
    expect(backupFileName(0, FIXED_DATE)).toBe('project.v0.20260314-150926.json');
    expect(backupFileName(0, FIXED_DATE, 2)).toBe('project.v0.20260314-150926-2.json');
  });
});

describe('format versions and parse errors (Requirements 5.8, 5.10)', () => {
  it('refuses a project from a newer app, reporting its version, without touching it', async () => {
    const { dir, file } = await projectFolder('Newer', { ...v1Project(), formatVersion: 7 }, MEDIA_FILES);
    const before = await readFile(file);
    expect(await storeWith().open(dir)).toMatchObject({ ok: false, reason: 'unsupported_version', formatVersion: 7 });
    expect(await readFile(file)).toEqual(before);
    expect(await exists(path.join(dir, 'backups'))).toBe(false);
  });

  it('returns an excerpt around a JSON syntax error', async () => {
    const text = '{\n  "formatVersion": 1,\n  "duration": 12.5,,\n  "media": {}\n}\n';
    const { dir, file } = await projectFolder('Broken', text, MEDIA_FILES);
    const opened = await storeWith().open(dir);
    expect(opened).toMatchObject({
      ok: false,
      reason: 'json_syntax',
      line: 3,
      column: 20,
      excerpt: {
        line: 3,
        caretColumn: 20,
        lines: [
          { number: 2, text: '  "formatVersion": 1,' },
          { number: 3, text: '  "duration": 12.5,,' },
          { number: 4, text: '  "media": {}' },
        ],
      },
    });
    expect(await readFile(file, 'utf8')).toBe(text);
  });
});

describe('missing media (Requirement 5.9)', () => {
  const media = { screen: 'media/screen.mp4', audioMic: 'media/audio_mic.wav', webcam: 'media/webcam.mp4' };

  async function incompleteProject(name = 'Incomplete') {
    const folder = await projectFolder(name, v1Project(media), ['events.jsonl']);
    const replacement = path.join(tmp, 'Elsewhere', 'take 2.MOV');
    await mkdir(path.dirname(replacement), { recursive: true });
    await writeFile(replacement, 'replacement video');
    return { ...folder, replacement, original: await readFile(folder.file) };
  }

  it('lists every missing file and keeps project.json unchanged', async () => {
    const { dir, file, original } = await incompleteProject();
    const state = expectPending(await storeWith().open(dir));
    expect(state).toMatchObject({ dir, canFinish: false });
    expect(state.missing).toEqual([
      { key: 'screen', ref: 'media/screen.mp4', required: true, status: 'missing' },
      { key: 'audioMic', ref: 'media/audio_mic.wav', required: false, status: 'missing' },
      { key: 'webcam', ref: 'media/webcam.mp4', required: false, status: 'missing' },
    ]);
    expect(state.errors.map((e) => e.path)).toEqual(['media.screen', 'media.audioMic', 'media.webcam']);
    expect(await readFile(file)).toEqual(original);
  });

  it('relinks by copying, drops optional tracks, and writes project.json only on finish', async () => {
    const { dir, file, original, replacement } = await incompleteProject();
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));

    const asked: unknown[] = [];
    const relinked = expectState(
      await store.relinkMedia(pendingId, 'screen', async (context) => {
        asked.push(context);
        return replacement;
      }),
    );
    expect(asked).toEqual([{ key: 'screen', dir, ref: 'media/screen.mp4' }]);
    expect(relinked.missing[0]).toMatchObject({ key: 'screen', status: 'relinked' });
    expect(relinked.canFinish).toBe(true);
    // Copied under the canonical name with the chosen file's (lowercased) extension.
    expect(await readFile(path.join(dir, 'media', 'screen.mov'), 'utf8')).toBe('replacement video');
    expect(await readFile(replacement, 'utf8')).toBe('replacement video');
    expect(await exists(path.join(dir, 'media', 'screen.mov.partial'))).toBe(false);

    expect(expectState(await store.dropMissingTrack(pendingId, 'audioMic')).missing[1]).toMatchObject({ status: 'dropped' });
    expect(await readFile(file)).toEqual(original);

    // The webcam stays missing: optional, so the project can still be opened.
    const opened = await store.finishOpen(pendingId);
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    expect(opened.missing).toEqual([{ key: 'webcam', ref: 'media/webcam.mp4', required: false, status: 'missing' }]);
    expect(opened.project.media).toEqual({ screen: 'media/screen.mov', webcam: 'media/webcam.mp4' });
    const saved = JSON.parse(await readFile(file, 'utf8')) as ProjectModel;
    expect(saved.media).toEqual({ screen: 'media/screen.mov', webcam: 'media/webcam.mp4' });
    expect(await exists(path.join(dir, 'backups'))).toBe(false);

    // The pending open is gone.
    expect(await store.finishOpen(pendingId)).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('does not rewrite project.json when the copy keeps the original reference', async () => {
    const { dir, file, original } = await incompleteProject();
    const sameName = path.join(tmp, 'screen.mp4');
    await writeFile(sameName, 'found it');
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    expectState(await store.relinkMedia(pendingId, 'screen', async () => sameName));
    expectState(await store.dropMissingTrack(pendingId, 'audioMic'));
    await store.cancelOpen(pendingId);

    const second = expectPending(await store.open(dir));
    expect(await readFile(file)).toEqual(original);
    expectState(await store.relinkMedia(second.pendingId, 'screen', async () => sameName));
    const opened = await store.finishOpen(second.pendingId);
    expect(opened.ok).toBe(true);
    expect(await readFile(file)).toEqual(original);
    expect(await readFile(path.join(dir, 'media', 'screen.mp4'), 'utf8')).toBe('found it');
  });

  it('refuses to drop required files and to relink files that are not missing', async () => {
    const { dir } = await incompleteProject();
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    expect(await store.dropMissingTrack(pendingId, 'screen')).toMatchObject({ ok: false, reason: 'required' });
    expect(await store.dropMissingTrack(pendingId, 'inputLog')).toMatchObject({ ok: false, reason: 'required' });
    expect(await store.dropMissingTrack(pendingId, 'audioSystem')).toMatchObject({ ok: false, reason: 'not_missing' });
    expect(await store.relinkMedia(pendingId, 'inputLog', async () => 'C:\\never-asked.jsonl')).toMatchObject({
      ok: false,
      reason: 'not_missing',
    });
    expect(await store.finishOpen(pendingId)).toMatchObject({ reason: 'missing_media', canFinish: false });
    expect(await store.dropMissingTrack('nope', 'webcam')).toMatchObject({ ok: false, reason: 'unknown_pending' });
  });

  it('rejects wrong file types, non-files and a cancelled dialog without copying', async () => {
    const { dir } = await incompleteProject();
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    const text = path.join(tmp, 'notes.txt');
    await writeFile(text, 'hello');

    expect(await store.relinkMedia(pendingId, 'screen', async () => text)).toMatchObject({ ok: false, reason: 'invalid_file' });
    expect(await store.relinkMedia(pendingId, 'audioMic', async () => path.join(tmp, 'gone.wav'))).toMatchObject({
      ok: false,
      reason: 'invalid_file',
    });
    expect(await store.relinkMedia(pendingId, 'screen', async () => 'relative/screen.mp4')).toMatchObject({
      ok: false,
      reason: 'invalid_file',
    });
    expect(await store.relinkMedia(pendingId, 'screen', async () => undefined)).toMatchObject({ ok: false, reason: 'canceled' });
    expect(await readdir(path.join(dir, 'media')).catch(() => [])).toEqual([]);
  });

  it('cancelling removes the copied files and leaves the folder as it was', async () => {
    const { dir, file, original, replacement } = await incompleteProject();
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    expectState(await store.relinkMedia(pendingId, 'screen', async () => replacement));
    expect(await exists(path.join(dir, 'media', 'screen.mov'))).toBe(true);

    await store.cancelOpen(pendingId);
    expect(await exists(path.join(dir, 'media', 'screen.mov'))).toBe(false);
    expect(await readFile(file)).toEqual(original);
    expect(await store.relinkMedia(pendingId, 'webcam', async () => replacement)).toMatchObject({
      ok: false,
      reason: 'unknown_pending',
    });
  });

  it('re-checks the files on finish', async () => {
    const { dir, replacement } = await incompleteProject();
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    expectState(await store.relinkMedia(pendingId, 'screen', async () => replacement));
    await rm(path.join(dir, 'media', 'screen.mov'));

    const result = expectPending(await store.finishOpen(pendingId));
    expect(result).toMatchObject({ pendingId, canFinish: false });
    expect(result.missing[0]).toMatchObject({ key: 'screen', status: 'missing' });
  });

  it('never overwrites an existing file when relinking', async () => {
    const { dir } = await projectFolder('Taken', v1Project({ screen: 'media/take1.mp4' }), ['events.jsonl', 'media/screen.mp4']);
    const replacement = path.join(tmp, 'new.mp4');
    await writeFile(replacement, 'new');
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    expectState(await store.relinkMedia(pendingId, 'screen', async () => replacement));
    const opened = await store.finishOpen(pendingId);
    expect(opened.ok && opened.project.media.screen).toBe('media/screen-2.mp4');
    expect(await readFile(path.join(dir, 'media', 'screen.mp4'), 'utf8')).toBe('content of media/screen.mp4');
  });

  it('refuses to finish when project.json changed on disk, keeping that change and removing the copies', async () => {
    const { dir, file, replacement } = await incompleteProject();
    const store = storeWith();
    const { pendingId } = expectPending(await store.open(dir));
    expectState(await store.relinkMedia(pendingId, 'screen', async () => replacement));
    expectState(await store.dropMissingTrack(pendingId, 'audioMic'));
    const edited = JSON.stringify({ ...v1Project(media), duration: 99 });
    await writeFile(file, edited);

    expect(await store.finishOpen(pendingId)).toMatchObject({ ok: false, reason: 'write_failed' });
    expect(await readFile(file, 'utf8')).toBe(edited);
    expect(await exists(path.join(dir, 'media', 'screen.mov'))).toBe(false);
  });

  it('migrates an old project with missing media only once the open is finished', async () => {
    const { dir, file } = await projectFolder('OldIncomplete', V_MINUS_1, ['events.jsonl']);
    const original = await readFile(file);
    const replacement = path.join(tmp, 'screen.webm');
    await writeFile(replacement, 'webm');
    const store = storeWith({ migrations: FAKE_CHAIN });

    const state = expectPending(await store.open(dir));
    expect(state.fromVersion).toBe(-1);
    expectState(await store.relinkMedia(state.pendingId, 'screen', async () => replacement));
    expect(await readFile(file)).toEqual(original);
    expect(await exists(path.join(dir, 'backups'))).toBe(false);

    const opened = await store.finishOpen(state.pendingId);
    expect(opened.ok && opened.project.media.screen).toBe('media/screen.webm');
    expect(await readFile(path.join(dir, 'backups', 'project.v-1.20260314-150926.json'))).toEqual(original);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ formatVersion: CURRENT_FORMAT_VERSION, media: { screen: 'media/screen.webm' } });
  });
});
