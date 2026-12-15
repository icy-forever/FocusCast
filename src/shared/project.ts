/**
 * Project storage results shared by the main process and the renderer.
 * No Electron, Node or DOM imports.
 */
import type { ProjectIssue, ProjectModel } from '../domain/model';

/**
 * Why a project could not be opened:
 *   - 'not_found': the folder or its project.json does not exist.
 *   - 'not_allowed': the folder is outside the projects root and was not created or chosen by the
 *     main process (renderer-supplied paths are untrusted).
 *   - 'read_failed': project.json exists but could not be read (permissions, locked file, ...).
 *   - 'json_syntax': project.json is not valid JSON; `line`, `column` and `excerpt` locate the
 *     error (Requirement 5.10).
 *   - 'invalid': valid JSON that does not match the project format, a format version older than
 *     every known migration, or a media reference that is not a plain relative path inside the
 *     project folder.
 *   - 'unsupported_version': written by a newer app; `formatVersion` says which (Requirement 5.8).
 *   - 'needs_migration': kept for compatibility; the store migrates old versions itself now.
 *   - 'migration_failed': an older format version could not be migrated (Requirement 5.7).
 *   - 'write_failed': writing the backup or the migrated/relinked project.json failed, or the
 *     file changed on disk while it was being opened. The original project.json is unchanged.
 *   - 'missing_media': referenced media files are missing; see `ProjectMissingMedia`
 *     (Requirement 5.9).
 * Except for 'missing_media' relinking (which copies files into the folder), a failed open
 * modifies nothing in the project folder.
 */
export type ProjectOpenFailure =
  | 'not_found'
  | 'not_allowed'
  | 'read_failed'
  | 'json_syntax'
  | 'invalid'
  | 'unsupported_version'
  | 'needs_migration'
  | 'migration_failed'
  | 'write_failed'
  | 'missing_media';

/** Files a project refers to. `inputLog` is `inputLogRef` (events.jsonl). */
export type MediaKey = 'screen' | 'audioSystem' | 'audioMic' | 'webcam' | 'inputLog';

export const MEDIA_KEYS: readonly MediaKey[] = Object.freeze([
  'screen',
  'audioSystem',
  'audioMic',
  'webcam',
  'inputLog',
] as const);

/** Required files can only be relinked; optional tracks may also be removed from the project. */
export function isRequiredMedia(key: MediaKey): boolean {
  return key === 'screen' || key === 'inputLog';
}

/** A media file that was missing when the open started, and what the user did about it. */
export interface MissingMediaItem {
  readonly key: MediaKey;
  /** Project-relative reference that was missing, as stored in project.json. */
  readonly ref: string;
  readonly required: boolean;
  /**
   *   - 'missing': still missing.
   *   - 'relinked': the user picked a replacement, now copied into the project folder.
   *   - 'dropped': the user removed this optional track from the project.
   */
  readonly status: 'missing' | 'relinked' | 'dropped';
}

/** A few lines around a JSON syntax error, for display with a caret. */
export interface SourceExcerpt {
  /** Consecutive lines; long lines are cut around the error and marked with `…`. */
  readonly lines: readonly { readonly number: number; readonly text: string }[];
  /** 1-based number of the line holding the error. */
  readonly line: number;
  /** 1-based position of the caret inside that line's `text` (UTF-16 code units). */
  readonly caretColumn: number;
}

export interface ProjectOpenSuccess {
  readonly ok: true;
  /** Random id the renderer uses to refer to the open project in later calls. */
  readonly projectId: string;
  /** Absolute project folder, for display. */
  readonly dir: string;
  readonly project: ProjectModel;
  /** Optional tracks the user chose to open without; present only when not empty. */
  readonly missing?: readonly MissingMediaItem[];
}

export interface ProjectOpenError {
  readonly ok: false;
  readonly reason: Exclude<ProjectOpenFailure, 'missing_media'>;
  readonly errors: ProjectIssue[];
  /** 1-based position of a JSON syntax error (only for 'json_syntax'). */
  readonly line?: number;
  readonly column?: number;
  /** Lines around the syntax error (only for 'json_syntax'). */
  readonly excerpt?: SourceExcerpt;
  /** Format version found in the file (for 'unsupported_version'). */
  readonly formatVersion?: number;
}

/**
 * The project is valid but media files are missing. The open stays pending in the main process
 * under `pendingId` until the user relinks or drops files and finishes, or cancels. project.json
 * is not written before the open is finished.
 */
export interface ProjectMissingMedia {
  readonly ok: false;
  readonly reason: 'missing_media';
  readonly errors: ProjectIssue[];
  readonly pendingId: string;
  /** Absolute project folder, for display. */
  readonly dir: string;
  readonly missing: readonly MissingMediaItem[];
  /** True when no required file is missing any more. */
  readonly canFinish: boolean;
  /** Older format version on disk; finishing backs it up and migrates it. */
  readonly fromVersion?: number;
}

export type ProjectOpenResult = ProjectOpenSuccess | ProjectOpenError | ProjectMissingMedia;

/**
 * Why relinking or dropping a missing file failed:
 *   - 'canceled': the user closed the file dialog.
 *   - 'unknown_pending': no pending open has this id (finished, cancelled or never existed).
 *   - 'not_missing': that file is not (or no longer) missing.
 *   - 'required': a required file cannot be dropped.
 *   - 'invalid_file': the chosen file has the wrong type or is not a file.
 *   - 'copy_failed': copying the chosen file into the project folder failed.
 */
export type PendingMediaFailure =
  | 'canceled'
  | 'unknown_pending'
  | 'not_missing'
  | 'required'
  | 'invalid_file'
  | 'copy_failed';

export type PendingMediaResult =
  | { readonly ok: true; readonly state: ProjectMissingMedia }
  | { readonly ok: false; readonly reason: PendingMediaFailure; readonly errors: ProjectIssue[] };

/**
 * Why a save, flush or close failed:
 *   - 'unknown_project': no open project has this id (never opened, or already closed).
 *   - 'invalid': the project was refused before anything was written; see `errors`.
 *   - 'write_failed': writing project.json failed; the previous file is left intact.
 */
export type ProjectSaveFailure = 'unknown_project' | 'invalid' | 'write_failed';

export type ProjectSaveResult =
  | { ok: true }
  | { ok: false; reason: ProjectSaveFailure; errors: ProjectIssue[] };
