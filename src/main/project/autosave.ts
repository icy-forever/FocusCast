/**
 * Debounced autosave (Requirement 5.2): saves the latest snapshot `delayMs` after the last change.
 *
 * Guarantees:
 *   - Trailing debounce: every `markDirty` restarts the timer, so a burst of changes is written
 *     once, `delayMs` after the last one.
 *   - Only the latest snapshot is written; intermediate snapshots are dropped.
 *   - Saves never overlap. When the timer fires (or `flush` is called) during a save, one more
 *     save with the latest snapshot runs right after the current one finishes.
 *   - A failed save keeps the data dirty: it is reported through `onError` and written again by
 *     the next change or `flush`. There is no automatic retry loop.
 */

export interface AutosaveTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AutosaveOptions<T> {
  /** Quiet period after the last change. Default 2000 ms. */
  readonly delayMs?: number;
  readonly save: (snapshot: T) => Promise<void>;
  /** Called for every failed save, including saves started by `flush`. */
  readonly onError?: (error: unknown, snapshot: T) => void;
  /** Injectable for tests; defaults to the global timer functions. */
  readonly timers?: AutosaveTimers;
}

export interface AutosaveScheduler<T> {
  /** Records `snapshot` as the latest state and restarts the debounce timer. */
  markDirty(snapshot: T): void;
  /**
   * Saves the pending snapshot now (if any) and waits until no save is running.
   * Rejects with the save error when the data is still unsaved afterwards.
   */
  flush(): Promise<void>;
  /**
   * Cancels the timer, drops any unsaved snapshot and ignores later `markDirty` calls.
   * Resolves once a save that is already running has finished. Call `flush` first to keep data.
   */
  dispose(): Promise<void>;
  /** True while a snapshot is waiting to be written. */
  readonly dirty: boolean;
}

export const AUTOSAVE_DELAY_MS = 2000;

const globalTimers: AutosaveTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export function createAutosaveScheduler<T>(options: AutosaveOptions<T>): AutosaveScheduler<T> {
  const delayMs = options.delayMs ?? AUTOSAVE_DELAY_MS;
  const timers = options.timers ?? globalTimers;

  let latest: { snapshot: T } | undefined;
  let dirty = false;
  /** Set when the timer fired or flush was called; the save loop only runs while it is set. */
  let requested = false;
  let timer: { handle: unknown } | undefined;
  let running: Promise<void> | undefined;
  let lastFailure: { error: unknown } | undefined;
  let disposed = false;

  const clearTimer = (): void => {
    if (timer === undefined) return;
    timers.clearTimeout(timer.handle);
    timer = undefined;
  };

  const saveLoop = async (): Promise<void> => {
    while (requested && dirty && latest !== undefined && !disposed) {
      requested = false;
      dirty = false;
      const { snapshot } = latest;
      try {
        await options.save(snapshot);
        lastFailure = undefined;
      } catch (error) {
        lastFailure = { error };
        // Still unsaved unless a newer snapshot already marked it dirty again.
        if (!disposed) dirty = true;
        try {
          options.onError?.(error, snapshot);
        } catch {
          // A failing error reporter must not break the scheduler.
        }
      }
    }
  };

  /** Starts the save loop unless it is running; the running loop picks up the request. */
  const kick = (): Promise<void> => {
    running ??= saveLoop().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    markDirty(snapshot) {
      if (disposed) return;
      latest = { snapshot };
      dirty = true;
      clearTimer();
      timer = {
        handle: timers.setTimeout(() => {
          timer = undefined;
          requested = true;
          void kick();
        }, delayMs),
      };
    },

    async flush() {
      for (;;) {
        clearTimer();
        const target = latest;
        if (dirty) requested = true;
        while (running !== undefined || (requested && dirty && !disposed)) await kick();
        if (!dirty || disposed) return;
        // An update can arrive while there is an in-flight write without its own timer
        // firing yet. Do not acknowledge the stale version or wait out another debounce.
        if (target !== latest) continue;
        if (lastFailure !== undefined) throw lastFailure.error;
      }
    },

    async dispose() {
      disposed = true;
      clearTimer();
      dirty = false;
      requested = false;
      latest = undefined;
      if (running !== undefined) await running;
    },

    get dirty() {
      return dirty;
    },
  };
}
