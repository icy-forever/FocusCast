import type { ProjectModel } from '../../domain/model';
import { deepEqual } from '../../domain/util/deepEqual';
import { sceneInputStyle } from '../../domain/pointerAppearance';

/**
 * Size was late-bound first (#22). Pass paintBound only when the caller supplies the complete
 * PointerStyle on every preview frame. Smoothing, crop, idle threshold, audio and time maps still
 * take the structural rebuild path.
 */
export function nextSceneSnapshot(previous: ProjectModel, current: ProjectModel, paintBound = false): ProjectModel {
  const style = paintBound ? sceneInputStyle(previous.style, current.style)
    : { ...current.style, cursor: { ...current.style.cursor, size: previous.style.cursor.size } };
  return deepEqual(previous, { ...current, style }) ? previous : current;
}
