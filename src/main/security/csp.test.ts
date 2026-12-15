import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy, hashInlineScripts } from './csp';

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(';').map((part) => {
      const [name = '', ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

describe('buildContentSecurityPolicy', () => {
  it('production policy contains no remote origins or inline relaxations', () => {
    const policy = buildContentSecurityPolicy();
    const d = directives(policy);
    expect(d.get('default-src')).toEqual(["'self'"]);
    expect(d.get('script-src')).toEqual(["'self'"]);
    expect(d.get('style-src')).toEqual(["'self'"]);
    expect(d.get('connect-src')).toEqual(["'self'"]);
    expect(d.get('object-src')).toEqual(["'none'"]);
    expect(policy).not.toMatch(/https?:|wss?:|unsafe-inline|unsafe-eval/);
  });

  it('development policy admits only the loopback dev server and its HMR socket', () => {
    const d = directives(buildContentSecurityPolicy({ devServerOrigin: 'http://localhost:5173/' }));
    expect(d.get('connect-src')).toEqual(["'self'", 'http://localhost:5173', 'ws://localhost:5173']);
    expect(d.get('script-src')).toEqual(["'self'"]);
  });

  it('ignores a non-loopback dev server origin', () => {
    const policy = buildContentSecurityPolicy({ devServerOrigin: 'http://example.com:5173' });
    expect(policy).toBe(buildContentSecurityPolicy());
  });
});

describe('hashInlineScripts', () => {
  it('hashes inline scripts and skips external ones', () => {
    const body = 'window.$RefreshReg$ = () => {};';
    const expected = `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
    const html = `<head><script type="module" src="/@vite/client"></script><script type="module">${body}</script></head>`;
    expect(hashInlineScripts(html)).toEqual([expected]);
  });
});
