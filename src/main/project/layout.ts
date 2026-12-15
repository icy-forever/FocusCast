/**
 * Project folder layout, folder naming and project-relative path handling.
 *
 * ```
 * <projectDir>/
 *   project.json
 *   media/        screen.mp4 | audio_system.wav | audio_mic.wav | webcam.mp4
 *   events.jsonl
 *   thumbnail.png
 *   backups/
 * ```
 *
 * File references inside project.json (`media.*`, `inputLogRef`) are relative to the project
 * folder and use forward slashes, so a project folder can be moved or copied as a whole.
 */
import path from 'node:path';
import type { ProjectIssue, ProjectModel } from '../../domain/model';

export const PROJECT_FILE = 'project.json';
/** Temporary file written next to project.json and renamed over it (Requirement 5.3). */
export const PROJECT_TMP_FILE = `${PROJECT_FILE}.tmp`;
export const MEDIA_DIR = 'media';
export const BACKUPS_DIR = 'backups';

/** Default project-relative references, exactly as they are stored in project.json. */
export const PROJECT_REFS = Object.freeze({
  screen: 'media/screen.mp4',
  audioSystem: 'media/audio_system.wav',
  audioMic: 'media/audio_mic.wav',
  webcam: 'media/webcam.mp4',
  events: 'events.jsonl',
  thumbnail: 'thumbnail.png',
} as const);

export type ProjectRefs = typeof PROJECT_REFS;

/** Absolute paths of the standard files and folders of one project. */
export interface ProjectPaths {
  readonly dir: string;
  readonly projectFile: string;
  readonly tmpFile: string;
  readonly mediaDir: string;
  readonly backupsDir: string;
  readonly screen: string;
  readonly audioSystem: string;
  readonly audioMic: string;
  readonly webcam: string;
  readonly events: string;
  readonly thumbnail: string;
}

export function projectPaths(dir: string): ProjectPaths {
  const at = (ref: string) => path.join(dir, ...ref.split('/'));
  return {
    dir,
    projectFile: path.join(dir, PROJECT_FILE),
    tmpFile: path.join(dir, PROJECT_TMP_FILE),
    mediaDir: path.join(dir, MEDIA_DIR),
    backupsDir: path.join(dir, BACKUPS_DIR),
    screen: at(PROJECT_REFS.screen),
    audioSystem: at(PROJECT_REFS.audioSystem),
    audioMic: at(PROJECT_REFS.audioMic),
    webcam: at(PROJECT_REFS.webcam),
    events: at(PROJECT_REFS.events),
    thumbnail: at(PROJECT_REFS.thumbnail),
  };
}

// ---------------------------------------------------------------------------------------------
// Folder names
// ---------------------------------------------------------------------------------------------

/** Characters Windows does not allow in file names, plus ASCII control characters. */
const FORBIDDEN_NAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
/** Reserved DOS device names, alone or followed by an extension (`CON`, `nul.txt`, `COM1`). */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;
/** Longest user title kept in a folder name, in code points; keeps paths well under MAX_PATH. */
export const MAX_TITLE_LENGTH = 60;

/**
 * Makes `name` safe as a single Windows file or folder name: forbidden characters become `_`,
 * whitespace runs collapse to one space, trailing dots and spaces are removed (Windows strips
 * them silently), reserved device names get a `_` prefix. May return an empty string.
 */
export function sanitizeFileName(name: string, maxLength = MAX_TITLE_LENGTH): string {
  let s = name.normalize('NFC').replace(/\s+/g, ' ').replace(FORBIDDEN_NAME_CHARS, '_').trim();
  const codePoints = Array.from(s);
  if (codePoints.length > maxLength) s = codePoints.slice(0, maxLength).join('');
  s = s.replace(/[. ]+$/, '');
  if (RESERVED_NAME.test(s)) s = `_${s}`;
  return s;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH.mm.ss <title>` in local time; the title part is omitted when empty. */
export function formatProjectDirName(date: Date, title?: string): string {
  const stamp =
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}.${pad2(date.getMinutes())}.${pad2(date.getSeconds())}`;
  const safeTitle = title === undefined ? '' : sanitizeFileName(title);
  return safeTitle === '' ? stamp : `${stamp} ${safeTitle}`;
}

// ---------------------------------------------------------------------------------------------
// Project-relative references
// ---------------------------------------------------------------------------------------------

const FORBIDDEN_REF_CHARS = /[<>:"|?*\x00-\x1f]/;

/**
 * Checks that `ref` is a plain relative path inside the project folder: forward slashes only,
 * no drive letter or leading slash, no empty, `.` or `..` segments, no characters Windows
 * forbids (which also rules out `file:stream` alternate data streams).
 *
 * @returns a description of the problem, or undefined when `ref` is acceptable.
 */
export function checkProjectRef(ref: string): string | undefined {
  if (ref.includes('\\')) return 'Must use forward slashes';
  if (ref.startsWith('/') || /^[a-zA-Z]:/.test(ref)) {
    return 'Must be a path relative to the project folder, not an absolute path';
  }
  for (const segment of ref.split('/')) {
    if (segment === '') return 'Must not contain empty path segments';
    if (segment === '.' || segment === '..') return 'Must not contain "." or ".." segments';
    if (FORBIDDEN_REF_CHARS.test(segment)) return 'Contains a character that is not allowed in file names';
  }
  return undefined;
}

/** True when `child` is strictly inside `parent` (both absolute). */
export function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Absolute path of a project-relative reference. Throws when `ref` fails `checkProjectRef` or
 * would resolve outside `dir`.
 */
export function resolveProjectRef(dir: string, ref: string): string {
  const problem = checkProjectRef(ref);
  if (problem !== undefined) throw new Error(`Invalid project file reference "${ref}": ${problem}`);
  const resolved = path.resolve(dir, ...ref.split('/'));
  if (!isPathInside(dir, resolved)) {
    throw new Error(`Project file reference "${ref}" points outside the project folder`);
  }
  return resolved;
}

/** One issue per file reference in `project` that `checkProjectRef` rejects. */
export function projectRefIssues(project: ProjectModel): ProjectIssue[] {
  const refs: Array<[string, string | undefined]> = [
    ['media.screen', project.media.screen],
    ['media.audioSystem', project.media.audioSystem],
    ['media.audioMic', project.media.audioMic],
    ['media.webcam', project.media.webcam],
    ['inputLogRef', project.inputLogRef],
  ];
  const issues: ProjectIssue[] = [];
  for (const [field, ref] of refs) {
    if (ref === undefined) continue;
    const problem = checkProjectRef(ref);
    if (problem !== undefined) issues.push({ path: field, message: problem });
  }
  return issues;
}
