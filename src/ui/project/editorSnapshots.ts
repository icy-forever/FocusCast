import type { ProjectModel } from '../../domain/model';
import { deepEqual } from '../../domain/util/deepEqual';

/**
 * Only size is a late-bound draw value in this phase. Every other editor input (including
 * smoothing, crop, time maps and media) still takes the established rebuild path.
 */
export function nextSceneSnapshot(previous: ProjectModel, current: ProjectModel): ProjectModel {
  return deepEqual(previous, { ...current, style: { ...current.style, cursor: {
    ...current.style.cursor, size: previous.style.cursor.size,
  } } }) ? previous : current;
}
