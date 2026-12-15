import { CURRENT_FORMAT_VERSION, ProjectSchema, type ProjectModel } from './schema';

/** One validation problem. `path` looks like `style.frame.padding` or `zoomSegments[2].end`. */
export interface ProjectIssue {
  path: string;
  message: string;
}

/**
 * Why parsing failed:
 *   - 'invalid': the data does not match the current format (see `errors`).
 *   - 'unsupported_version': written by a newer app; the user must upgrade (Requirement 5.8).
 *   - 'needs_migration': an older format version; migrate it first (Requirement 5.7, task 4.2).
 */
export type ProjectParseFailure = 'invalid' | 'unsupported_version' | 'needs_migration';

export type ParseProjectResult =
  | { ok: true; project: ProjectModel }
  | { ok: false; reason: ProjectParseFailure; errors: ProjectIssue[] };

/** Formats a zod issue path: `['zoomSegments', 2, 'end']` becomes `zoomSegments[2].end`. */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${key}]`;
    else if (typeof key === 'symbol') out += `[${String(key)}]`;
    else out += out === '' ? key : `.${key}`;
  }
  return out;
}

/**
 * Validates untrusted data (e.g. parsed project.json) against the current project format.
 * Never throws and never mutates `input`; on success `project` is a fresh copy.
 */
export function parseProject(input: unknown): ParseProjectResult {
  try {
    const versionFailure = checkFormatVersion(input);
    if (versionFailure !== undefined) return versionFailure;

    const result = ProjectSchema.safeParse(input);
    if (result.success) return { ok: true, project: result.data };
    return { ok: false, reason: 'invalid', errors: result.error.issues.flatMap(toProjectIssues) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: 'invalid', errors: [{ path: '', message: `Could not validate project: ${detail}` }] };
  }
}

/**
 * Checks the version before the full schema: files from other versions may be shaped differently,
 * so validating them field by field would only produce noise.
 */
function checkFormatVersion(input: unknown): ParseProjectResult | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: 'invalid', errors: [{ path: '', message: 'Expected a project object' }] };
  }
  const version: unknown = (input as Record<string, unknown>)['formatVersion'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return {
      ok: false,
      reason: 'invalid',
      errors: [{ path: 'formatVersion', message: 'Expected a positive integer format version' }],
    };
  }
  if (version > CURRENT_FORMAT_VERSION) {
    return {
      ok: false,
      reason: 'unsupported_version',
      errors: [
        {
          path: 'formatVersion',
          message: `Project format version ${version} is newer than the supported version ${CURRENT_FORMAT_VERSION}; upgrade the app to open it`,
        },
      ],
    };
  }
  if (version < CURRENT_FORMAT_VERSION) {
    return {
      ok: false,
      reason: 'needs_migration',
      errors: [
        {
          path: 'formatVersion',
          message: `Project format version ${version} must be migrated to version ${CURRENT_FORMAT_VERSION}`,
        },
      ],
    };
  }
  return undefined;
}

type ZodIssueLike = { path: PropertyKey[]; message: string; code?: string; keys?: readonly string[] };

/** One issue per unknown key, so each points at the offending field rather than its parent. */
function toProjectIssues(issue: ZodIssueLike): ProjectIssue[] {
  if (issue.code === 'unrecognized_keys' && issue.keys !== undefined && issue.keys.length > 0) {
    return issue.keys.map((key) => ({ path: formatPath([...issue.path, key]), message: 'Unrecognized key' }));
  }
  return [{ path: formatPath(issue.path), message: issue.message }];
}
