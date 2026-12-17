/**
 * ProjectStore (main process): creates project folders, writes project.json atomically, loads
 * and validates projects, and autosaves edits (Requirement 5.1 to 5.6).
 *
 * Least privilege: the renderer never names a file to write. Every open project gets a random
 * `projectId`; save, flush and close take that id and the store maps it to the folder. Folders
 * can only be opened when they lie under `root`, were created by this store, or were allowed by
 * the main process (`allowDir`, for a folder the user picked in a native dialog).
 *
 * Opening (Requirements 5.7 to 5.10): older format versions are migrated with a backup first,
 * newer ones are refused, broken JSON is reported with its position. Missing media files keep
 * the open pending (`relinkMedia`, `dropMissingTrack`, `finishOpen`, `cancelOpen`).
 *
 * Recording flow (task 3.7):
 *   1. `create()` before recording: makes the folder structure and returns the paths to write.
 *   2. The recorder writes media into `media/` and the input log into `events.jsonl`.
 *   3. `finalize(projectId, project)` after stop: validates and writes the first project.json.
 *      `discard(projectId)` instead deletes a folder that was never finalized (Requirement 3.8).
 */
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { CURRENT_FORMAT_VERSION, parseProject, type ProjectIssue, type ProjectModel } from '../../domain/model';
import { deepClone } from '../../domain/util/clone';
import { MIGRATIONS, migrateToCurrent, type Migration } from '../../domain/migrations';
import {
  isRequiredMedia,
  type MediaKey,
  type MissingMediaItem,
  type PendingMediaResult,
  type ProjectMissingMedia,
  type ProjectOpenError,
  type ProjectOpenFailure,
  type ProjectOpenResult,
  type ProjectSaveResult,
} from '../../shared/project';
import { errorCode, writeFileAtomic, type AtomicWriteOptions, type WritableFileHandle } from './atomicWrite';
import { AUTOSAVE_DELAY_MS, createAutosaveScheduler, type AutosaveScheduler } from './autosave';
import { findJsonSyntaxError, jsonErrorExcerpt } from './jsonSyntax';
import {
  BACKUPS_DIR,
  MEDIA_DIR,
  PROJECT_REFS,
  formatProjectDirName,
  isPathInside,
  projectPaths,
  projectRefIssues,
  resolveProjectRef,
  type ProjectPaths,
  type ProjectRefs,
} from './layout';
import { acceptedExtension, findMissingMedia, freeRelinkRef, getMediaRef, isExistingFile, setMediaRef } from './media';

// ---------------------------------------------------------------------------------------------
// File system seam
// ---------------------------------------------------------------------------------------------

/** The file system calls the store uses. Tests inject failures through it. */
export interface ProjectFs {
  mkdir(dir: string, options: { recursive: boolean }): Promise<unknown>;
  readFile(file: string, encoding: 'utf8'): Promise<string>;
  open(file: string, flags: 'w'): Promise<WritableFileHandle>;
  rename(from: string, to: string): Promise<void>;
  rm(target: string, options: { force: boolean; recursive?: boolean }): Promise<void>;
  realpath(target: string): Promise<string>;
  stat(target: string): Promise<{ isFile(): boolean }>;
  /** `exclusive` fails with EEXIST instead of replacing an existing `to`. */
  copyFile(from: string, to: string, options?: { exclusive?: boolean }): Promise<void>;
}

export const nodeProjectFs: ProjectFs = {
  mkdir: (dir, options) => fsp.mkdir(dir, options),
  readFile: (file, encoding) => fsp.readFile(file, encoding),
  open: (file, flags) => fsp.open(file, flags),
  rename: (from, to) => fsp.rename(from, to),
  rm: (target, options) =>
    fsp.rm(target, { force: options.force, recursive: options.recursive ?? false, maxRetries: 3 }),
  realpath: (target) => fsp.realpath(target),
  stat: (target) => fsp.stat(target),
  copyFile: (from, to, options) =>
    fsp.copyFile(from, to, options?.exclusive === true ? fsConstants.COPYFILE_EXCL : 0),
};

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

export interface ProjectStoreOptions {
  /** Projects root, e.g. `<Videos>/FocusCast/Projects`. Created on first `create()`. */
  readonly root: string;
  readonly fs?: ProjectFs;
  /** Autosave quiet period; default 2000 ms (Requirement 5.2). */
  readonly autosaveDelayMs?: number;
  /** Called whenever writing project.json fails, including debounced saves nobody awaits. */
  readonly onSaveError?: (projectId: string, error: unknown) => void;
  /** Clock for folder names. */
  readonly now?: () => Date;
  readonly createId?: () => string;
  readonly atomicWrite?: AtomicWriteOptions;
  /** Format migrations; defaults to the production registry. Tests inject fake chains. */
  readonly migrations?: readonly Migration[];
}

/** Context handed to the file picker of `relinkMedia`. */
export interface RelinkPickContext {
  readonly key: MediaKey;
  /** Absolute project folder, a sensible place to start browsing. */
  readonly dir: string;
  /** The missing project-relative reference. */
  readonly ref: string;
}

/** Returns the absolute path of the chosen file, or undefined when the user cancelled. */
export type RelinkPicker = (context: RelinkPickContext) => Promise<string | undefined>;

/** A project folder made by `create()`, ready for the recorder to write into. */
export interface PreparedProject {
  readonly projectId: string;
  /** Absolute, symlink-resolved project folder. */
  readonly dir: string;
  /** Absolute paths for the recorder to write media and the input log to. */
  readonly paths: ProjectPaths;
  /** The matching project-relative references to put into the ProjectModel. */
  readonly refs: ProjectRefs;
}

export interface ProjectStore {
  /** Creates `<root>/<YYYY-MM-DD HH.mm.ss title>/` with `media/` and `backups/`. */
  create(options?: { title?: string }): Promise<PreparedProject>;
  /** Writes the first project.json of a created project. */
  finalize(projectId: string, project: ProjectModel): Promise<ProjectSaveResult>;
  /** Deletes a created project folder that was never finalized. Throws for any other id. */
  discard(projectId: string): Promise<void>;
  /**
   * Loads `<dir>/project.json`. Opening a folder that is already open flushes it and returns the
   * same `projectId`. A failed open changes nothing on disk.
   *
   * An older format version is migrated: the original file is first copied to
   * `backups/project.v<from>.<YYYYMMDD-HHmmss>.json`, then the migrated project is written
   * atomically (Requirement 5.7). When referenced media files are missing the open stays pending
   * and 'missing_media' is returned (Requirement 5.9); nothing is written until `finishOpen`.
   */
  open(dir: string): Promise<ProjectOpenResult>;
  /**
   * Replaces a missing file of a pending open: asks `pick` for a file, copies it into the
   * project folder under the canonical name (`media/screen.<ext>`, `events.jsonl`, ...) and
   * points the reference at the copy. project.json is not written yet.
   */
  relinkMedia(pendingId: string, key: MediaKey, pick: RelinkPicker): Promise<PendingMediaResult>;
  /** Removes a missing optional track (system audio, microphone, webcam) from a pending open. */
  dropMissingTrack(pendingId: string, key: MediaKey): Promise<PendingMediaResult>;
  /**
   * Completes a pending open once no required file is missing: re-checks the files, writes the
   * backup and project.json when needed, and returns the opened project. Optional tracks still
   * missing are listed in `missing` of the result. A failed write cancels the pending open.
   */
  finishOpen(pendingId: string): Promise<ProjectOpenResult>;
  /** Abandons a pending open and deletes the files `relinkMedia` copied for it. */
  cancelOpen(pendingId: string): Promise<void>;
  /** Lets `open` accept `dir` although it is outside the root (main-process callers only). */
  allowDir(dir: string): Promise<void>;
  /** Validates and writes immediately; waits for any running autosave first. */
  save(projectId: string, project: ProjectModel): Promise<ProjectSaveResult>;
  /**
   * Validates now and schedules a debounced save of the latest data. Input is re-validated
   * because it usually comes from the renderer.
   */
  update(projectId: string, project: ProjectModel): ProjectSaveResult;
  /** Writes pending changes now. */
  flush(projectId: string): Promise<ProjectSaveResult>;
  /** Writes pending changes of every open project; failures go to `onSaveError`. */
  flushAll(): Promise<void>;
  /**
   * Flushes and forgets the project. When the final write fails the project stays open and the
   * failure is returned, so unsaved edits are not dropped silently.
   */
  close(projectId: string): Promise<ProjectSaveResult>;
  getDir(projectId: string): string | undefined;
  getPaths(projectId: string): ProjectPaths | undefined;
  /** Resolve a previously opened/finalized local media reference for main-process use. */
  resolveMedia(projectId: string, key: MediaKey): Promise<string | undefined>;
  snapshot(projectId: string): ProjectModel | undefined;
}

// ---------------------------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------------------------

interface Entry {
  readonly id: string;
  readonly dir: string;
  readonly key: string;
  readonly scheduler: AutosaveScheduler<ProjectModel>;
  finalized: boolean;
  mediaRefs?: Readonly<Partial<Record<MediaKey, string>>>;
  latest?: ProjectModel;
}

/** A valid project read from disk, on its way to being opened. */
interface OpenCandidate {
  readonly dir: string;
  readonly key: string;
  /** project.json exactly as read, to detect changes on disk before writing it. */
  readonly originalText: string;
  /** Format version on disk; lower than current means the project was migrated in memory. */
  readonly fromVersion: number;
  /** Migrated and, after relinking or dropping, re-pointed project data. */
  readonly project: ProjectModel;
  /** References were changed by relinking or dropping since the file was read. */
  refsChanged: boolean;
}

/** An open waiting for the user to deal with missing media files. */
interface PendingOpen extends OpenCandidate {
  readonly id: string;
  items: MissingMediaItem[];
  /** Absolute paths of files `relinkMedia` copied in; `cancelOpen` deletes them again. */
  readonly copied: string[];
  /** Serializes relink, drop, finish and cancel of this pending open. */
  lock: Promise<unknown>;
}

/** Limit for `name (2)`, `name (3)`, ... when several projects start in the same second. */
const MAX_NAME_SUFFIX = 1000;

/** Limit for `-2`, `-3`, ... when two backups are made in the same second. */
const MAX_BACKUP_SUFFIX = 100;

const NOT_FOUND_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `project.v<from>.<YYYYMMDD-HHmmss>[-n].json` in local time. */
export function backupFileName(fromVersion: number, date: Date, n = 1): string {
  const stamp =
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `project.v${fromVersion}.${stamp}${n === 1 ? '' : `-${n}`}.json`;
}

/** project.json field holding the reference, for issue paths. */
function mediaFieldPath(key: MediaKey): string {
  return key === 'inputLog' ? 'inputLogRef' : `media.${key}`;
}

function pendingFailure(reason: Exclude<PendingMediaResult, { ok: true }>['reason'], message: string): PendingMediaResult {
  return { ok: false, reason, errors: [{ path: '', message }] };
}

function migrationFailure(result: Extract<ReturnType<typeof migrateToCurrent>, { ok: false }>): ProjectOpenError {
  switch (result.reason) {
    case 'unsupported_version':
      return {
        ok: false,
        reason: 'unsupported_version',
        errors: result.errors,
        ...(result.fromVersion === undefined ? {} : { formatVersion: result.fromVersion }),
      };
    case 'migration_failed':
      return { ok: false, reason: 'migration_failed', errors: result.errors };
    case 'invalid':
    case 'missing_version':
    case 'no_path':
      return { ok: false, reason: 'invalid', errors: result.errors };
  }
}

function unknownProject(): ProjectSaveResult {
  return { ok: false, reason: 'unknown_project', errors: [{ path: '', message: 'No open project has this id' }] };
}

function writeFailed(error: unknown): ProjectSaveResult {
  return {
    ok: false,
    reason: 'write_failed',
    errors: [{ path: '', message: `Could not write project.json: ${describeError(error)}` }],
  };
}

function openFailed(
  reason: Exclude<ProjectOpenFailure, 'missing_media'>,
  message: string,
  issuePath = '',
): ProjectOpenError {
  return { ok: false, reason, errors: [{ path: issuePath, message }] };
}

/** Validates data about to be written, including the project-relative file references. */
function validateForWrite(input: unknown): { ok: true; project: ProjectModel } | { ok: false; errors: ProjectIssue[] } {
  const parsed = parseProject(input);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const refIssues = projectRefIssues(parsed.project);
  if (refIssues.length > 0) return { ok: false, errors: refIssues };
  return { ok: true, project: parsed.project };
}

/** Pretty-printed with a trailing newline; `formatVersion` is part of every valid project. */
export function serializeProject(project: ProjectModel): string {
  return `${JSON.stringify(project, null, 2)}\n`;
}

export function createProjectStore(options: ProjectStoreOptions): ProjectStore {
  const fs = options.fs ?? nodeProjectFs;
  const root = path.resolve(options.root);
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const delayMs = options.autosaveDelayMs ?? AUTOSAVE_DELAY_MS;

  const migrations = options.migrations ?? MIGRATIONS;

  const entries = new Map<string, Entry>();
  const entriesByKey = new Map<string, Entry>();
  /** Folders `open` accepts outside the root: created by this store or allowed by main. */
  const allowedKeys = new Set<string>();
  const pendings = new Map<string, PendingOpen>();
  const pendingsByKey = new Map<string, PendingOpen>();

  /** Identity of a folder for comparisons; Windows paths are case-insensitive. */
  const dirKey = (dir: string): string => (process.platform === 'win32' ? dir.toLowerCase() : dir);

  const realRoot = async (): Promise<string> => {
    try {
      return await fs.realpath(root);
    } catch {
      return root;
    }
  };

  const writeProject = (dir: string, project: ProjectModel): Promise<void> =>
    writeFileAtomic(fs, projectPaths(dir).projectFile, serializeProject(project), options.atomicWrite);

  const register = (dir: string, finalized: boolean): Entry => {
    const id = createId();
    const scheduler = createAutosaveScheduler<ProjectModel>({
      delayMs,
      save: (project) => writeProject(dir, project),
      onError: (error) => options.onSaveError?.(id, error),
    });
    const entry: Entry = { id, dir, key: dirKey(dir), scheduler, finalized };
    entries.set(id, entry);
    entriesByKey.set(entry.key, entry);
    return entry;
  };

  function rememberMedia(entry: Entry, project: ProjectModel): void {
    const refs: Partial<Record<MediaKey, string>> = {};
    for (const key of ['screen', 'audioSystem', 'audioMic', 'webcam', 'inputLog'] as const) {
      const ref = getMediaRef(project, key);
      if (ref !== undefined) refs[key] = ref;
    }
    entry.mediaRefs = Object.freeze(refs);
  }

  const forget = (entry: Entry): void => {
    entries.delete(entry.id);
    entriesByKey.delete(entry.key);
  };

  const flushEntry = async (entry: Entry): Promise<ProjectSaveResult> => {
    try {
      await entry.scheduler.flush();
      return { ok: true };
    } catch (error) {
      return writeFailed(error);
    }
  };

  const update = (projectId: string, project: ProjectModel): ProjectSaveResult => {
    const entry = entries.get(projectId);
    if (entry === undefined) return unknownProject();
    const validated = validateForWrite(project);
    if (!validated.ok) return { ok: false, reason: 'invalid', errors: validated.errors };
    // The parsed copy shares nothing with the caller, so later mutations cannot leak into a save.
    entry.latest = validated.project;
    entry.scheduler.markDirty(validated.project);
    return { ok: true };
  };

  const save = async (projectId: string, project: ProjectModel): Promise<ProjectSaveResult> => {
    const scheduled = update(projectId, project);
    if (!scheduled.ok) return scheduled;
    const entry = entries.get(projectId);
    return entry === undefined ? unknownProject() : flushEntry(entry);
  };

  // --- Opening: migration backup, missing media, pending opens ---------------------------------

  /** Copies project.json into backups/ under a name that does not exist yet. */
  const backupProjectFile = async (paths: ProjectPaths, fromVersion: number): Promise<string> => {
    await fs.mkdir(paths.backupsDir, { recursive: true });
    const date = now();
    for (let n = 1; n <= MAX_BACKUP_SUFFIX; n++) {
      const target = path.join(paths.backupsDir, backupFileName(fromVersion, date, n));
      try {
        await fs.copyFile(paths.projectFile, target, { exclusive: true });
        return target;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
    }
    throw new Error('Could not find a free backup file name');
  };

  /**
   * Final step of every successful open. Writes only when the project was migrated or its
   * references changed: re-checks that project.json is still what was read, backs it up first
   * when migrating (a failed backup aborts before anything is written), then replaces it
   * atomically. Registers the project and returns it.
   */
  const commitOpen = async (
    candidate: OpenCandidate,
    stillMissing: readonly MissingMediaItem[],
  ): Promise<ProjectOpenResult> => {
    const paths = projectPaths(candidate.dir);
    const migrating = candidate.fromVersion < CURRENT_FORMAT_VERSION;

    if (migrating || candidate.refsChanged) {
      let onDisk: string;
      try {
        onDisk = await fs.readFile(paths.projectFile, 'utf8');
      } catch (error) {
        return openFailed('write_failed', `Could not read project.json again before writing it: ${describeError(error)}`, 'project.json');
      }
      if (onDisk !== candidate.originalText) {
        return openFailed('write_failed', 'project.json changed on disk while the project was being opened; open it again', 'project.json');
      }
      if (migrating) {
        try {
          await backupProjectFile(paths, candidate.fromVersion);
        } catch (error) {
          return openFailed('write_failed', `Could not back up project.json before migrating it: ${describeError(error)}`, 'project.json');
        }
      }
      try {
        await writeProject(candidate.dir, candidate.project);
      } catch (error) {
        return openFailed(
          'write_failed',
          `Could not write the ${migrating ? 'migrated' : 'updated'} project.json: ${describeError(error)}`,
          'project.json',
        );
      }
    } else if (!entriesByKey.has(candidate.key)) {
      // A leftover temporary file comes from a write interrupted before its rename; project.json
      // is the last complete save. Only removed for folders without a scheduler of their own.
      await fs.rm(paths.tmpFile, { force: true }).catch(() => undefined);
    }

    const entry = entriesByKey.get(candidate.key) ?? register(candidate.dir, true);
    rememberMedia(entry, candidate.project);
    entry.latest = deepClone(candidate.project);
    return {
      ok: true,
      projectId: entry.id,
      dir: candidate.dir,
      project: candidate.project,
      ...(stillMissing.length > 0 ? { missing: stillMissing.map((item) => ({ ...item })) } : {}),
    };
  };

  const pendingState = (pending: PendingOpen): ProjectMissingMedia => ({
    ok: false,
    reason: 'missing_media',
    errors: pending.items
      .filter((item) => item.status === 'missing')
      .map((item) => ({ path: mediaFieldPath(item.key), message: `File not found: ${item.ref}` })),
    pendingId: pending.id,
    dir: pending.dir,
    missing: pending.items.map((item) => ({ ...item })),
    canFinish: !pending.items.some((item) => item.required && item.status === 'missing'),
    ...(pending.fromVersion < CURRENT_FORMAT_VERSION ? { fromVersion: pending.fromVersion } : {}),
  });

  /** Runs `task` after every earlier task of the same pending open. */
  const runExclusive = <T>(pending: PendingOpen, task: () => Promise<T>): Promise<T> => {
    const result = pending.lock.then(task, task);
    pending.lock = result.catch(() => undefined);
    return result;
  };

  const isLive = (pending: PendingOpen): boolean => pendings.get(pending.id) === pending;

  const forgetPending = (pending: PendingOpen): void => {
    pendings.delete(pending.id);
    if (pendingsByKey.get(pending.key) === pending) pendingsByKey.delete(pending.key);
  };

  const removeCopies = async (pending: PendingOpen): Promise<void> => {
    await Promise.all(pending.copied.map((file) => fs.rm(file, { force: true }).catch(() => undefined)));
    pending.copied.length = 0;
  };

  const cancelPending = (pending: PendingOpen): Promise<void> =>
    runExclusive(pending, async () => {
      if (!isLive(pending)) return;
      forgetPending(pending);
      await removeCopies(pending);
    });

  const startPending = async (
    candidate: OpenCandidate,
    missing: readonly { key: MediaKey; ref: string; required: boolean }[],
  ): Promise<ProjectMissingMedia> => {
    // Opening the same folder again replaces an earlier pending open of it.
    const previous = pendingsByKey.get(candidate.key);
    if (previous !== undefined) await cancelPending(previous);
    const pending: PendingOpen = {
      ...candidate,
      id: createId(),
      items: missing.map((item) => ({ ...item, status: 'missing' })),
      copied: [],
      lock: Promise.resolve(),
    };
    pendings.set(pending.id, pending);
    pendingsByKey.set(pending.key, pending);
    return pendingState(pending);
  };

  /** Brings item statuses in line with the files on disk right now. */
  const refreshItems = (pending: PendingOpen, missingNow: readonly { key: MediaKey; ref: string; required: boolean }[]): void => {
    const missingKeys = new Set(missingNow.map((item) => item.key));
    pending.items = pending.items.map((item) =>
      item.status === 'dropped' ? item : { ...item, status: missingKeys.has(item.key) ? 'missing' : 'relinked' },
    );
    for (const item of missingNow) {
      if (!pending.items.some((known) => known.key === item.key)) pending.items.push({ ...item, status: 'missing' });
    }
  };

  const mkdirUnique = async (baseName: string): Promise<string> => {
    for (let n = 1; n <= MAX_NAME_SUFFIX; n++) {
      const candidate = path.join(root, n === 1 ? baseName : `${baseName} (${n})`);
      try {
        // Non-recursive mkdir fails with EEXIST instead of silently reusing a folder.
        await fs.mkdir(candidate, { recursive: false });
        return candidate;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
    }
    throw new Error(`Could not find a free project folder name for "${baseName}" in ${root}`);
  };

  return {
    async create(createOptions = {}) {
      await fs.mkdir(root, { recursive: true });
      const created = await mkdirUnique(formatProjectDirName(now(), createOptions.title));
      const dir = await fs.realpath(created);
      await fs.mkdir(path.join(dir, MEDIA_DIR), { recursive: true });
      await fs.mkdir(path.join(dir, BACKUPS_DIR), { recursive: true });
      allowedKeys.add(dirKey(dir));
      const entry = register(dir, false);
      return { projectId: entry.id, dir, paths: projectPaths(dir), refs: PROJECT_REFS };
    },

    async finalize(projectId, project) {
      const result = await save(projectId, project);
      const entry = entries.get(projectId);
      if (result.ok && entry !== undefined) {
        entry.finalized = true;
        rememberMedia(entry, project);
      }
      return result;
    },

    async discard(projectId) {
      const entry = entries.get(projectId);
      if (entry === undefined) throw new Error('No open project has this id');
      if (entry.finalized) throw new Error('Only a project that was never finalized can be discarded');
      await entry.scheduler.dispose();
      forget(entry);
      allowedKeys.delete(entry.key);
      await fs.rm(entry.dir, { force: true, recursive: true });
    },

    async open(dir) {
      if (!path.isAbsolute(dir)) return openFailed('not_allowed', 'Expected an absolute folder path');

      let real: string;
      try {
        real = await fs.realpath(dir);
      } catch (error) {
        return NOT_FOUND_CODES.has(errorCode(error) ?? '')
          ? openFailed('not_found', `Project folder not found: ${dir}`)
          : openFailed('read_failed', `Could not access the project folder: ${describeError(error)}`);
      }

      const key = dirKey(real);
      if (!allowedKeys.has(key) && !isPathInside(await realRoot(), real)) {
        return openFailed(
          'not_allowed',
          'Projects can only be opened from the projects folder or from a folder chosen in the open dialog',
        );
      }

      // Make the file on disk current before reading it again.
      const existing = entriesByKey.get(key);
      if (existing !== undefined) {
        const flushed = await flushEntry(existing);
        // Never replace an open dirty project with an older disk snapshot.
        if (!flushed.ok) return openFailed('write_failed', '工程中的修改尚未写入磁盘。请返回原工程重试保存。');
      }

      const paths = projectPaths(real);
      let originalText: string;
      try {
        originalText = await fs.readFile(paths.projectFile, 'utf8');
      } catch (error) {
        return NOT_FOUND_CODES.has(errorCode(error) ?? '')
          ? openFailed('not_found', 'project.json not found in the project folder', 'project.json')
          : openFailed('read_failed', `Could not read project.json: ${describeError(error)}`, 'project.json');
      }
      // Editors such as Notepad may add a byte order mark; JSON.parse rejects it.
      const text = originalText.charCodeAt(0) === 0xfeff ? originalText.slice(1) : originalText;

      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch (error) {
        const located = findJsonSyntaxError(text);
        if (located === undefined) return openFailed('json_syntax', describeError(error));
        return {
          ok: false,
          reason: 'json_syntax',
          errors: [{ path: '', message: located.message }],
          line: located.line,
          column: located.column,
          excerpt: jsonErrorExcerpt(text, located.line, located.column),
        };
      }

      // Older versions are migrated in memory here; nothing is written before commitOpen.
      const migrated = migrateToCurrent(data, migrations);
      if (!migrated.ok) return migrationFailure(migrated);
      const refIssues = projectRefIssues(migrated.project);
      if (refIssues.length > 0) return { ok: false, reason: 'invalid', errors: refIssues };

      const candidate: OpenCandidate = {
        dir: real,
        key,
        originalText,
        fromVersion: migrated.fromVersion,
        project: migrated.project,
        refsChanged: false,
      };
      const missing = await findMissingMedia(fs, real, candidate.project);
      if (missing.length > 0) return startPending(candidate, missing);
      return commitOpen(candidate, []);
    },

    async relinkMedia(pendingId, key, pick) {
      const pending = pendings.get(pendingId);
      if (pending === undefined) return pendingFailure('unknown_pending', 'No pending open has this id');
      return runExclusive(pending, async (): Promise<PendingMediaResult> => {
        if (!isLive(pending)) return pendingFailure('unknown_pending', 'No pending open has this id');
        const index = pending.items.findIndex((item) => item.key === key && item.status === 'missing');
        const item = pending.items[index];
        if (item === undefined) return pendingFailure('not_missing', `The ${key} file is not missing`);

        const source = await pick({ key, dir: pending.dir, ref: item.ref });
        if (source === undefined) return pendingFailure('canceled', 'No file was chosen');
        if (!isLive(pending)) return pendingFailure('unknown_pending', 'No pending open has this id');

        const ext = path.isAbsolute(source) ? acceptedExtension(key, source) : undefined;
        if (ext === undefined) {
          return pendingFailure('invalid_file', `This file type cannot be used for ${mediaFieldPath(key)}`);
        }
        if (!(await isExistingFile(fs, source))) return pendingFailure('invalid_file', 'The chosen path is not a file');

        let ref: string;
        let target: string;
        try {
          ref = await freeRelinkRef(fs, pending.dir, key, ext);
          target = resolveProjectRef(pending.dir, ref);
          await fs.mkdir(path.dirname(target), { recursive: true });
          // Copy under a temporary name so an interrupted copy never looks like a complete file.
          const partial = `${target}.partial`;
          try {
            await fs.copyFile(source, partial);
            await fs.rename(partial, target);
          } catch (error) {
            await fs.rm(partial, { force: true }).catch(() => undefined);
            throw error;
          }
        } catch (error) {
          return pendingFailure('copy_failed', `Could not copy the file into the project folder: ${describeError(error)}`);
        }

        pending.copied.push(target);
        setMediaRef(pending.project, key, ref);
        if (ref !== item.ref) pending.refsChanged = true;
        pending.items[index] = { ...item, status: 'relinked' };
        return { ok: true, state: pendingState(pending) };
      });
    },

    async dropMissingTrack(pendingId, key) {
      const pending = pendings.get(pendingId);
      if (pending === undefined) return pendingFailure('unknown_pending', 'No pending open has this id');
      return runExclusive(pending, async (): Promise<PendingMediaResult> => {
        if (!isLive(pending)) return pendingFailure('unknown_pending', 'No pending open has this id');
        if (isRequiredMedia(key)) return pendingFailure('required', `The ${key} file is required and cannot be removed`);
        const index = pending.items.findIndex((item) => item.key === key && item.status === 'missing');
        const item = pending.items[index];
        if (item === undefined) return pendingFailure('not_missing', `The ${key} file is not missing`);
        setMediaRef(pending.project, key, undefined);
        pending.refsChanged = true;
        pending.items[index] = { ...item, status: 'dropped' };
        return { ok: true, state: pendingState(pending) };
      });
    },

    async finishOpen(pendingId) {
      const pending = pendings.get(pendingId);
      if (pending === undefined) return openFailed('not_found', 'No pending open has this id');
      return runExclusive(pending, async (): Promise<ProjectOpenResult> => {
        if (!isLive(pending)) return openFailed('not_found', 'No pending open has this id');
        // A relinked file may have been removed again, or another one may have gone missing.
        refreshItems(pending, await findMissingMedia(fs, pending.dir, pending.project));
        const state = pendingState(pending);
        if (!state.canFinish) return state;

        forgetPending(pending);
        const result = await commitOpen(
          pending,
          pending.items.filter((item) => item.status === 'missing'),
        );
        // Failed: nothing was written, so the copies are removed too and the folder is unchanged.
        if (!result.ok) await removeCopies(pending);
        return result;
      });
    },

    async cancelOpen(pendingId) {
      const pending = pendings.get(pendingId);
      if (pending !== undefined) await cancelPending(pending);
    },

    async allowDir(dir) {
      allowedKeys.add(dirKey(await fs.realpath(dir)));
    },

    save,
    update,

    async flush(projectId) {
      const entry = entries.get(projectId);
      return entry === undefined ? unknownProject() : flushEntry(entry);
    },

    async flushAll() {
      // Failures were already reported to onSaveError by the scheduler.
      await Promise.all([...entries.values()].map((entry) => flushEntry(entry)));
    },

    async close(projectId) {
      const entry = entries.get(projectId);
      if (entry === undefined) return unknownProject();
      const flushed = await flushEntry(entry);
      if (!flushed.ok) return flushed;
      await entry.scheduler.dispose();
      forget(entry);
      return { ok: true };
    },

    getDir(projectId) {
      return entries.get(projectId)?.dir;
    },

    async resolveMedia(projectId, key) {
      const entry = entries.get(projectId);
      const ref = entry?.mediaRefs?.[key];
      if (!entry?.finalized || ref === undefined || ref.length === 0) return;
      // Never follow a network share or symlink out of the opened project.
      if (process.platform === 'win32' && entry.dir.startsWith('\\\\')) return;
      try {
        const target = await fs.realpath(resolveProjectRef(entry.dir, ref));
        if (!isPathInside(entry.dir, target) || !acceptedExtension(key, target) ||
            !await isExistingFile(fs, target) || entries.get(projectId) !== entry ||
            entry.mediaRefs?.[key] !== ref) return;
        return target;
      } catch {
        return undefined;
      }
    },

    snapshot(projectId) {
      const entry = entries.get(projectId);
      return entry?.finalized && entry.latest ? deepClone(entry.latest) : undefined;
    },

    getPaths(projectId) {
      const dir = entries.get(projectId)?.dir;
      return dir === undefined ? undefined : projectPaths(dir);
    },
  };
}

/** `<Videos>/FocusCast/Projects`. */
export function defaultProjectsRoot(videosDir: string): string {
  return path.join(videosDir, 'FocusCast', 'Projects');
}
