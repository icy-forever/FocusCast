/**
 * project.json format migrations (Requirements 5.7, 5.8). Pure: data in, data out.
 *
 * Every format change bumps `CURRENT_FORMAT_VERSION` (src/domain/model/schema.ts) and adds one
 * `Migration` to `MIGRATIONS` that turns version N data into version N+1 data (or any later
 * version). `migrateToCurrent` reads `formatVersion` from the raw JSON, applies the chain in
 * order and validates the result with `parseProject`.
 *
 * Version 2 adds non-destructive video split boundaries; earlier recordings open with no splits.
 */
import { CURRENT_FORMAT_VERSION, parseProject, type ProjectIssue, type ProjectModel } from '../model';
import { deepClone } from '../util/clone';

export interface Migration {
  /** Format version this migration reads. */
  readonly from: number;
  /** Format version it produces; greater than `from`. */
  readonly to: number;
  /**
   * Returns the data in format `to`, including `formatVersion: to`. Must be pure and must not
   * mutate `raw` (the runner passes a private copy anyway).
   */
  migrate(raw: unknown): unknown;
}

/** Production migrations, oldest first. Existing files are backed up by ProjectStore. */
export const MIGRATIONS: readonly Migration[] = Object.freeze([
  { from: 1, to: 2, migrate(raw: unknown) {
    return { ...(raw as Record<string, unknown>), formatVersion: 2, videoSplits: [] };
  } },
]);

/**
 * Why migrating failed:
 *   - 'invalid': not a JSON object, or the migrated data does not match the current format.
 *   - 'missing_version': `formatVersion` is absent or not an integer.
 *   - 'unsupported_version': newer than this app; the user must upgrade (Requirement 5.8).
 *   - 'no_path': older than every known migration.
 *   - 'migration_failed': a migration threw or produced the wrong `formatVersion`.
 */
export type MigrationFailure = 'invalid' | 'missing_version' | 'unsupported_version' | 'no_path' | 'migration_failed';

export type MigrateResult =
  | {
      readonly ok: true;
      readonly project: ProjectModel;
      /** `formatVersion` of the input. Equals CURRENT_FORMAT_VERSION when nothing was migrated. */
      readonly fromVersion: number;
      /** Versions reached by each applied migration, in order; empty when none was needed. */
      readonly applied: readonly number[];
    }
  | {
      readonly ok: false;
      readonly reason: MigrationFailure;
      readonly errors: ProjectIssue[];
      /** `formatVersion` of the input, when it had one. */
      readonly fromVersion?: number;
    };

/** `formatVersion` of raw project data, or undefined when it is missing or not an integer. */
export function sniffFormatVersion(raw: unknown): number | undefined {
  if (!isPlainObject(raw)) return undefined;
  const version: unknown = raw['formatVersion'];
  return typeof version === 'number' && Number.isSafeInteger(version) ? version : undefined;
}

/**
 * The migrations leading from `from` to `to`, in order, or undefined when the registry has no
 * complete path. Each step uses the first migration whose `from` matches the current version.
 */
export function planMigrations(
  from: number,
  to: number,
  migrations: readonly Migration[] = MIGRATIONS,
): Migration[] | undefined {
  const plan: Migration[] = [];
  let version = from;
  while (version < to) {
    const step = migrations.find((m) => m.from === version);
    if (step === undefined || step.to <= version || step.to > to) return undefined;
    plan.push(step);
    version = step.to;
  }
  return version === to ? plan : undefined;
}

/**
 * Problems in a migration registry: steps that do not move forward, duplicate `from` versions,
 * or targets beyond `current`. Empty for a valid registry.
 */
export function migrationRegistryProblems(
  migrations: readonly Migration[] = MIGRATIONS,
  current: number = CURRENT_FORMAT_VERSION,
): string[] {
  const problems: string[] = [];
  const seen = new Set<number>();
  for (const m of migrations) {
    if (!Number.isSafeInteger(m.from) || !Number.isSafeInteger(m.to)) {
      problems.push(`Migration ${m.from} -> ${m.to} must use integer versions`);
    }
    if (m.to <= m.from) problems.push(`Migration ${m.from} -> ${m.to} does not move forward`);
    if (m.to > current) problems.push(`Migration ${m.from} -> ${m.to} targets a version newer than ${current}`);
    if (seen.has(m.from)) problems.push(`More than one migration starts at version ${m.from}`);
    seen.add(m.from);
  }
  return problems;
}

/**
 * Brings raw project data (parsed project.json) to the current format and validates it.
 * Never throws and never mutates `raw`.
 */
export function migrateToCurrent(raw: unknown, migrations: readonly Migration[] = MIGRATIONS): MigrateResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid', errors: [{ path: '', message: 'Expected a project object' }] };
  }
  const fromVersion = sniffFormatVersion(raw);
  if (fromVersion === undefined) {
    return {
      ok: false,
      reason: 'missing_version',
      errors: [{ path: 'formatVersion', message: 'Expected an integer format version' }],
    };
  }
  if (fromVersion > CURRENT_FORMAT_VERSION) {
    return {
      ok: false,
      reason: 'unsupported_version',
      fromVersion,
      errors: [
        {
          path: 'formatVersion',
          message: `Project format version ${fromVersion} is newer than the supported version ${CURRENT_FORMAT_VERSION}; upgrade FocusCast to open it`,
        },
      ],
    };
  }

  const plan = planMigrations(fromVersion, CURRENT_FORMAT_VERSION, migrations);
  if (plan === undefined) {
    return {
      ok: false,
      reason: 'no_path',
      fromVersion,
      errors: [
        {
          path: 'formatVersion',
          message: `Project format version ${fromVersion} is not supported: no migration leads to version ${CURRENT_FORMAT_VERSION}`,
        },
      ],
    };
  }

  // A private copy: a migration that mutates its argument cannot reach the caller's data.
  let data: unknown = plan.length > 0 ? deepClone(raw) : raw;
  const applied: number[] = [];
  for (const step of plan) {
    try {
      data = step.migrate(data);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        reason: 'migration_failed',
        fromVersion,
        errors: [{ path: '', message: `Migrating format version ${step.from} to ${step.to} failed: ${detail}` }],
      };
    }
    const produced = sniffFormatVersion(data);
    if (produced !== step.to) {
      return {
        ok: false,
        reason: 'migration_failed',
        fromVersion,
        errors: [
          {
            path: 'formatVersion',
            message: `Migrating format version ${step.from} to ${step.to} produced format version ${String(produced)}`,
          },
        ],
      };
    }
    applied.push(step.to);
  }

  // parseProject returns a fresh copy, so the result never aliases `raw`.
  const parsed = parseProject(data);
  if (!parsed.ok) return { ok: false, reason: 'invalid', fromVersion, errors: parsed.errors };
  return { ok: true, project: parsed.project, fromVersion, applied };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
