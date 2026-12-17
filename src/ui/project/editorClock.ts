import { useSyncExternalStore } from 'react';

export interface EditorClock {
  get(): number;
  set(time: number): void;
  subscribe(listener: () => void): () => void;
}

/** Only playhead, timecode and time-dependent affordances subscribe. Editing panels don't. */
export function createEditorClock(): EditorClock {
  let time = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => time,
    set(next) {
      if (time === next || !Number.isFinite(next)) return;
      time = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const idle = () => () => {};
export function useEditorTime(clock: EditorClock, active = true): number {
  return useSyncExternalStore(active ? clock.subscribe : idle, clock.get);
}
