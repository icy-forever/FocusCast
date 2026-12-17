import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { BRAND } from './src/shared/brand';
import { buildContentSecurityPolicy, hashInlineScripts } from './src/main/security/csp';

/**
 * Injects the renderer Content-Security-Policy as the first <head> element. Runs last so it
 * sees the final HTML: in dev the policy admits the loopback Vite server and hashes the React
 * Refresh preamble; in production it admits only the bundled files. See src/main/security/csp.ts.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'focuscast:content-security-policy',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const devServerOrigin = ctx.server?.resolvedUrls?.local[0];
        const policy = buildContentSecurityPolicy({
          devServerOrigin,
          inlineScriptHashes: hashInlineScripts(html),
        });
        return [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  };
}

export default defineConfig({
  main: {
    // Entry: src/main/index.ts (electron-vite default). Output: out/main.
    // Runtime `dependencies` stay external (externalizeDeps defaults to true), so native
    // modules such as uiohook-napi and koffi load their .node binary from node_modules at
    // runtime. koffi's binary lives in the platform package @koromix/koffi-win32-x64; a packager
    // must ship it unpacked (outside the asar archive) like uiohook-napi's prebuilds.
  },
  preload: {
    build: {
      // Sandboxed preloads cannot require() npm packages, so bundle every dependency.
      externalizeDeps: false,
    },
  },
  renderer: {
    root: resolve('src/ui'),
    build: {
      rolldownOptions: {
        input: resolve('src/ui/index.html'),
      },
    },
    plugins: [react(), {
      name: 'focuscast:display-title',
      transformIndexHtml: (html) => html.replace('__FOCUSCAST_DISPLAY_TITLE__', () => BRAND.name),
    }, contentSecurityPolicy()],
  },
});
