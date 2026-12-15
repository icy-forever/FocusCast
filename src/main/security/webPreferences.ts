import type { WebPreferences } from 'electron';

/**
 * webPreferences for every app window that loads the renderer: context isolation, sandbox, no
 * Node integration, only the allowlisted `window.api` bridge from the preload script.
 * Returns a fresh object so callers cannot share and mutate one instance.
 */
export function secureWebPreferences(preloadPath: string): WebPreferences {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    // Chromium's spellchecker downloads dictionaries from a remote CDN.
    spellcheck: false,
  };
}
