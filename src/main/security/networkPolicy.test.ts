import { describe, expect, it } from 'vitest';
import {
  isAllowedRequestUrl,
  isAppEntryUrl,
  resolveDevServerOrigin,
  type NetworkPolicy,
} from './networkPolicy';

const production: NetworkPolicy = {};
const development: NetworkPolicy = { devServerOrigin: 'http://localhost:5173' };

describe('isAllowedRequestUrl', () => {
  it('allows local schemes in every mode', () => {
    for (const policy of [production, development]) {
      expect(isAllowedRequestUrl('file:///D:/app/out/renderer/index.html', policy)).toBe(true);
      expect(isAllowedRequestUrl('devtools://devtools/bundled/devtools_app.html', policy)).toBe(true);
      expect(isAllowedRequestUrl('blob:file:///2f6c6c1e-0b1a-4b7e-9d1c-3a6f1b2c4d5e', policy)).toBe(true);
      expect(isAllowedRequestUrl('data:image/png;base64,iVBORw0KGgo=', policy)).toBe(true);
    }
  });

  it('blocks UNC file URLs that would reach a remote host', () => {
    expect(isAllowedRequestUrl('file://attacker.example/share/x.png', production)).toBe(false);
    expect(isAllowedRequestUrl('file://192.168.1.5/share/x.png', development)).toBe(false);
  });

  it('blocks remote and network schemes in production, including localhost', () => {
    const blocked = [
      'https://example.com/',
      'http://example.com/track?id=1',
      'wss://example.com/socket',
      'ws://localhost:5173/',
      'http://localhost:5173/src/main.tsx',
      'http://127.0.0.1:8080/',
      'ftp://example.com/file',
    ];
    for (const url of blocked) {
      expect(isAllowedRequestUrl(url, production), url).toBe(false);
    }
  });

  it('allows only the loopback dev server origin and its HMR socket in development', () => {
    expect(isAllowedRequestUrl('http://localhost:5173/', development)).toBe(true);
    expect(isAllowedRequestUrl('http://localhost:5173/@vite/client', development)).toBe(true);
    expect(isAllowedRequestUrl('ws://localhost:5173/?token=abc', development)).toBe(true);

    expect(isAllowedRequestUrl('http://localhost:3000/', development)).toBe(false);
    expect(isAllowedRequestUrl('https://localhost:5173/', development)).toBe(false);
    expect(isAllowedRequestUrl('ws://localhost:3000/', development)).toBe(false);
    expect(isAllowedRequestUrl('https://example.com/', development)).toBe(false);
  });

  it('ignores a dev server origin that is not loopback', () => {
    const policy: NetworkPolicy = { devServerOrigin: 'http://dev.example.com:5173' };
    expect(isAllowedRequestUrl('http://dev.example.com:5173/', policy)).toBe(false);
    expect(isAllowedRequestUrl('ws://dev.example.com:5173/', policy)).toBe(false);
  });

  it('allows registered app schemes only', () => {
    const policy: NetworkPolicy = { appSchemes: ['focuscast-media'] };
    expect(isAllowedRequestUrl('focuscast-media://project/screen.mp4', policy)).toBe(true);
    expect(isAllowedRequestUrl('other-scheme://x', policy)).toBe(false);
  });

  it('blocks malformed URLs', () => {
    expect(isAllowedRequestUrl('not a url', production)).toBe(false);
    expect(isAllowedRequestUrl('', development)).toBe(false);
  });
});

describe('resolveDevServerOrigin', () => {
  it('accepts http(s) loopback URLs and normalises them to an origin', () => {
    expect(resolveDevServerOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(resolveDevServerOrigin('http://127.0.0.1:5174/index.html')).toBe('http://127.0.0.1:5174');
    expect(resolveDevServerOrigin('http://[::1]:5173/')).toBe('http://[::1]:5173');
  });

  it('rejects missing, remote and non-http values', () => {
    expect(resolveDevServerOrigin(undefined)).toBeUndefined();
    expect(resolveDevServerOrigin('https://example.com')).toBeUndefined();
    expect(resolveDevServerOrigin('file:///C:/index.html')).toBeUndefined();
  });
});

describe('isAppEntryUrl', () => {
  const fileEntry = 'file:///D:/app/out/renderer/index.html';

  it('matches the entry document, ignoring query and hash', () => {
    expect(isAppEntryUrl(fileEntry, fileEntry)).toBe(true);
    expect(isAppEntryUrl(`${fileEntry}#/editor`, fileEntry)).toBe(true);
    expect(isAppEntryUrl('http://localhost:5173/', 'http://localhost:5173')).toBe(true);
  });

  it('rejects other documents, origins and schemes', () => {
    expect(isAppEntryUrl('file:///D:/other.html', fileEntry)).toBe(false);
    expect(isAppEntryUrl('file://host/D:/app/out/renderer/index.html', fileEntry)).toBe(false);
    expect(isAppEntryUrl('https://example.com/', 'http://localhost:5173')).toBe(false);
    expect(isAppEntryUrl('http://localhost:5174/', 'http://localhost:5173')).toBe(false);
  });
});
