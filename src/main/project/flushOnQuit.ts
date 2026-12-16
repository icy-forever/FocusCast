import type { ProjectStore } from './store';

/** The part of Electron's `app` this module uses. */
export interface QuittingApp {
  on(event: 'before-quit', listener: (event: { preventDefault(): void }) => void): unknown;
  quit(): void;
}

/**
 * Delays quitting until every open project has written its pending changes. The first
 * `before-quit` is cancelled, the store is flushed, then the app quits for real. Write failures
 * were already reported through the store's `onSaveError`; they do not block quitting.
 */
export function flushProjectsBeforeQuit(app: QuittingApp, store: Pick<ProjectStore, 'flushAll'>, onError?: (error: unknown) => void): void {
  let flushed = false;
  let flushing = false;
  app.on('before-quit', (event) => {
    if (flushed) return;
    event.preventDefault();
    if (flushing) return;
    flushing = true;
    void store
      .flushAll()
      .catch((error: unknown) => onError ? onError(error) : console.error('[project] flush before quit failed'))
      .finally(() => {
        flushed = true;
        app.quit();
      });
  });
}
