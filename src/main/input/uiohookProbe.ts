/**
 * Load check for `uiohook-napi`, the native global mouse/keyboard hook used by InputHookService
 * (task 3.6). It only loads the module and never calls `uIOhook.start()`, so no hook is installed.
 *
 * Native module notes:
 * - uiohook-napi ships N-API prebuilds (`prebuilds/win32-x64/uiohook-napi.node`). N-API is
 *   ABI-stable across Node and Electron releases, so Electron needs no `@electron/rebuild` step.
 * - It is a runtime dependency, so electron-vite externalizes it from the main bundle and the
 *   `.node` file is loaded from node_modules. A packager must keep it outside the asar archive
 *   (electron-builder unpacks `*.node` files automatically).
 */

export interface UiohookProbeResult {
  readonly loaded: boolean;
  /** Human-readable reason the module failed to load. */
  readonly error?: string;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function probeUiohook(): Promise<UiohookProbeResult> {
  try {
    const { uIOhook } = await import('uiohook-napi');
    if (typeof uIOhook.start !== 'function') {
      return { loaded: false, error: '输入钩子模块 uiohook-napi 缺少 start 接口' };
    }
    return { loaded: true };
  } catch (error) {
    return { loaded: false, error: `无法加载输入钩子模块 uiohook-napi：${describeError(error)}` };
  }
}
