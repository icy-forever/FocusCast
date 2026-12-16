import { deepClone } from './util/clone';
import { deepEqual } from './util/deepEqual';

export interface HistoryManager<T> {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  read(): T;
  /** One completed edit. Change a drag draft freely, then commit it once on release. */
  commit(next: T): boolean;
  undo(): boolean;
  redo(): boolean;
}

/** Per-project immutable snapshots (Requirements 23.1–23.6). Never retain caller-owned objects. */
export function createHistory<T>(initial: T, limit = 100): HistoryManager<T> {
  const capacity = Number.isSafeInteger(limit) ? Math.max(100, limit) : 100;
  let current = deepClone(initial);
  const undo: T[] = [];
  const redo: T[] = [];
  function stash(value: T): void {
    undo.push(value);
    if (undo.length > capacity) undo.shift();
  }
  return {
    get canUndo() { return undo.length !== 0; },
    get canRedo() { return redo.length !== 0; },
    read: () => deepClone(current),
    commit(next) {
      if (deepEqual(next, current)) return false;
      stash(current);
      current = deepClone(next);
      redo.length = 0;
      return true;
    },
    undo() {
      if (undo.length === 0) return false;
      redo.push(current);
      current = undo.pop()!;
      return true;
    },
    redo() {
      if (redo.length === 0) return false;
      stash(current);
      current = redo.pop()!;
      return true;
    },
  };
}
