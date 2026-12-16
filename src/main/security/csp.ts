/**
 * Content Security Policy for the renderer. Injected as a <meta> tag by the Vite plugin in
 * `electron.vite.config.ts`, so dev and production builds get a policy matching their origin.
 *
 * Production policy and why each source exists:
 *   default-src 'self'          everything else (fonts, workers, frames) only from the app bundle
 *   script-src  'self' + hashes  bundled scripts; inline scripts only by exact sha256 hash
 *   style-src   'self'          bundled CSS files
 *   img-src     + data: blob:   capture-source thumbnails (data URLs) and generated object URLs
 *   media-src   + blob:         locally decoded or generated media
 *   object-src / base-uri / form-action 'none'  no plugins, no <base> hijack, no form posts
 * No remote origin appears anywhere. `'wasm-unsafe-eval'` is not included; add it (with a
 * comment) only when a WebAssembly module is actually loaded.
 *
 * Development-only relaxations (never present in a production build):
 *   connect-src + dev origin + ws://  Vite module requests and the HMR websocket (loopback only)
 *   script-src  + sha256 of the React Refresh preamble, which plugin-react injects inline
 *   style-src   + 'unsafe-inline'    Vite injects imported CSS through <style> elements in dev
 */

import { createHash } from 'node:crypto';
import { resolveDevServerOrigin } from './networkPolicy';
import { PREVIEW_MEDIA_ORIGIN } from '../../shared/preview';

export interface CspOptions {
  /** Vite dev server origin. Only set when serving in development. */
  readonly devServerOrigin?: string | undefined;
  /** CSP hash sources (`'sha256-…'`) for inline scripts present in the HTML. */
  readonly inlineScriptHashes?: readonly string[];
}

export function buildContentSecurityPolicy(options: CspOptions = {}): string {
  const devOrigin = resolveDevServerOrigin(options.devServerOrigin);
  const devSocket = devOrigin?.replace(/^http/, 'ws');
  const hashes = options.inlineScriptHashes ?? [];

  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", ...hashes]],
    ['style-src', devOrigin ? ["'self'", "'unsafe-inline'"] : ["'self'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['media-src', ["'self'", 'blob:', PREVIEW_MEDIA_ORIGIN]],
    ['connect-src', devOrigin && devSocket ? ["'self'", devOrigin, devSocket] : ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
  ];

  return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}

const INLINE_SCRIPT_RE = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

/** Returns CSP hash sources for every non-empty inline <script> element in `html`. */
export function hashInlineScripts(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT_RE)) {
    const body = match[1] ?? '';
    if (body.length === 0) continue;
    const digest = createHash('sha256').update(body, 'utf8').digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return [...new Set(hashes)];
}
