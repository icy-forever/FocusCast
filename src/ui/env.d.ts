import type { RendererApi } from '../shared/ipc';

declare global {
  interface Window {
    /** Typed IPC bridge exposed by `src/preload/index.ts`. */
    readonly api: RendererApi;
  }
}

export {};
