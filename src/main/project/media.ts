/**
 * Media references of a project: which files it needs, which are missing, and where a
 * replacement chosen by the user is copied to (Requirement 5.9).
 */
import path from 'node:path';
import type { ProjectModel } from '../../domain/model';
import { MEDIA_KEYS, isRequiredMedia, type MediaKey } from '../../shared/project';
import { errorCode } from './atomicWrite';
import { MEDIA_DIR, resolveProjectRef } from './layout';

/** Where a relinked file goes and which file types are accepted for it. */
export interface RelinkTarget {
  /** Project-relative folder ('' for the project folder itself). */
  readonly dir: string;
  /** File name without extension; the chosen file's extension is kept. */
  readonly stem: string;
  /** Lowercase extensions with the dot. */
  readonly extensions: readonly string[];
}

const VIDEO_EXTENSIONS = Object.freeze(['.mp4', '.mov', '.mkv', '.webm']);
const AUDIO_EXTENSIONS = Object.freeze(['.wav', '.m4a']);

export const RELINK_TARGETS: Readonly<Record<MediaKey, RelinkTarget>> = Object.freeze({
  screen: { dir: MEDIA_DIR, stem: 'screen', extensions: VIDEO_EXTENSIONS },
  audioSystem: { dir: MEDIA_DIR, stem: 'audio_system', extensions: AUDIO_EXTENSIONS },
  audioMic: { dir: MEDIA_DIR, stem: 'audio_mic', extensions: AUDIO_EXTENSIONS },
  webcam: { dir: MEDIA_DIR, stem: 'webcam', extensions: VIDEO_EXTENSIONS },
  inputLog: { dir: '', stem: 'events', extensions: Object.freeze(['.jsonl']) },
});

/** Highest `-N` suffix tried when the canonical name is taken. */
const MAX_NAME_SUFFIX = 100;

export function getMediaRef(project: ProjectModel, key: MediaKey): string | undefined {
  return key === 'inputLog' ? project.inputLogRef : project.media[key];
}

/** Sets (or, with undefined, removes) a reference in place. `inputLog` and `screen` cannot be removed. */
export function setMediaRef(project: ProjectModel, key: MediaKey, ref: string | undefined): void {
  if (key === 'inputLog' || key === 'screen') {
    if (ref === undefined) throw new Error(`The ${key} reference is required`);
    if (key === 'inputLog') project.inputLogRef = ref;
    else project.media.screen = ref;
    return;
  }
  if (ref === undefined) delete project.media[key];
  else project.media[key] = ref;
}

/** The file system calls the media checks need. */
export interface MediaFs {
  stat(target: string): Promise<{ isFile(): boolean }>;
}

/** True when `file` exists and is a regular file. Any failure to look counts as missing. */
export async function isExistingFile(fs: MediaFs, file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * The referenced files of `project` that do not exist in `dir`, in `MEDIA_KEYS` order.
 * References must already have passed `projectRefIssues`.
 */
export async function findMissingMedia(
  fs: MediaFs,
  dir: string,
  project: ProjectModel,
): Promise<{ key: MediaKey; ref: string; required: boolean }[]> {
  const checks = MEDIA_KEYS.map(async (key) => {
    const ref = getMediaRef(project, key);
    if (ref === undefined) return undefined;
    const present = await isExistingFile(fs, resolveProjectRef(dir, ref));
    return present ? undefined : { key, ref, required: isRequiredMedia(key) };
  });
  return (await Promise.all(checks)).filter((item) => item !== undefined);
}

/** Lowercase extension of `file` when it is acceptable for `key`, otherwise undefined. */
export function acceptedExtension(key: MediaKey, file: string): string | undefined {
  const ext = path.extname(file).toLowerCase();
  return RELINK_TARGETS[key].extensions.includes(ext) ? ext : undefined;
}

/**
 * A free project-relative name for a relinked file: `media/screen.mp4`, then `media/screen-2.mp4`
 * and so on. Never returns the name of an existing file.
 */
export async function freeRelinkRef(fs: MediaFs, dir: string, key: MediaKey, ext: string): Promise<string> {
  const target = RELINK_TARGETS[key];
  for (let n = 1; n <= MAX_NAME_SUFFIX; n++) {
    const name = `${target.stem}${n === 1 ? '' : `-${n}`}${ext}`;
    const ref = target.dir === '' ? name : `${target.dir}/${name}`;
    try {
      await fs.stat(resolveProjectRef(dir, ref));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return ref;
      throw error;
    }
  }
  throw new Error(`Could not find a free file name for ${target.stem}${ext} in ${dir}`);
}
