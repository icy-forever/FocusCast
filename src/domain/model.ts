/**
 * Project model public API: zod schemas (single source of truth), inferred types, defaults and
 * validation. See `model/schema.ts` for the coordinate, time and size conventions.
 */
export * from './model/schema';
export {
  DEFAULT_AUDIO,
  DEFAULT_STYLE,
  FOLLOW_SPEED_PRESETS,
  createDefaultProject,
  createDefaultStyle,
  resolveSpring,
  type NewProjectParams,
} from './model/defaults';
export {
  formatPath,
  parseProject,
  type ParseProjectResult,
  type ProjectIssue,
  type ProjectParseFailure,
} from './model/parse';
export { deepEqual } from './util/deepEqual';
export type { DeepReadonly } from './util/clone';
