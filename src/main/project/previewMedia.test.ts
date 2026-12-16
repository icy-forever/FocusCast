import { Buffer } from 'node:buffer';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREVIEW_MEDIA_ORIGIN, previewTrackUrl } from '../../shared/preview';
import { createPreviewMediaHandler, loadProjectPreview, type ResolveMedia } from './previewMedia';

const ID = '3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f';
const url = previewTrackUrl(ID, 'screen');
let dir: string;
let media: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'focuscast-preview-test-'));
  media = join(dir, 'screen.mp4');
  await writeFile(media, Buffer.from('0123456789'));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const handler = () => createPreviewMediaHandler(async (id, key) => id === ID && key === 'screen' ? media : undefined);

it('excludes encoder preroll without shifting subsequent physical run offsets', async () => {
  await writeFile(join(dir, 'screen_capture.json'), JSON.stringify({ version: 1, runs: [
    { sourceTimeStart: 0, mediaStart: 0, mediaDuration: 2, preroll: 0.25 },
    { sourceTimeStart: 1.75, mediaStart: 2, mediaDuration: 1, preroll: 0.125 },
    { sourceTimeStart: 2.625, mediaStart: 3, mediaDuration: 1 },
  ] }));
  const result = await loadProjectPreview(ID, async (_id, key) => key === 'screen' ? media : undefined);
  expect(result).toMatchObject({ ok: true, source: { screenTiming: [
    { sourceTimeStart: 0, mediaStart: 0.25, mediaDuration: 1.75 },
    { sourceTimeStart: 1.75, mediaStart: 2.125, mediaDuration: 0.875 },
    { sourceTimeStart: 2.625, mediaStart: 3, mediaDuration: 1 },
  ] } });
});

describe('preview protocol', () => {
  it.each([
    ['bytes=0-1', '01', 'bytes 0-1/10'],
    ['bytes=3-6', '3456', 'bytes 3-6/10'],
    ['bytes=8-', '89', 'bytes 8-9/10'],
    ['bytes=-2', '89', 'bytes 8-9/10'],
    ['bytes=8-30', '89', 'bytes 8-9/10'],
  ])('serves %s for seeking without a full-file copy', async (range, bytes, contentRange) => {
    const result = await handler()(new Request(url, { headers: { range } }));
    expect(result.status).toBe(206);
    expect(result.headers.get('Content-Type')).toBe('video/mp4');
    expect(result.headers.get('Content-Range')).toBe(contentRange);
    expect(result.headers.get('Content-Length')).toBe(String(bytes.length));
    expect(await result.text()).toBe(bytes);
  });

  it('supports a full request and HEAD metadata without streaming', async () => {
    const serve = handler();
    const response = await serve(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).toBe('0123456789');
    const head = await serve(new Request(url, { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe('10');
    expect(head.body).toBeNull();
  });

  it.each(['bytes=-0', 'bytes=10-', 'bytes=3-1', 'bytes=0-1,4-5'])('rejects unsupported ranges (%s)', async (range) => {
    const result = await handler()(new Request(url, { headers: { range } }));
    expect(result.status).toBe(416);
    expect(result.headers.get('Content-Range')).toBe('bytes */10');
  });

  it('accepts only an open project id and known media keys', async () => {
    const resolve = vi.fn<ResolveMedia>().mockResolvedValue(undefined);
    const serve = createPreviewMediaHandler(resolve);
    expect((await serve(new Request(`${PREVIEW_MEDIA_ORIGIN}/${ID}/inputLog`))).status).toBe(404);
    expect((await serve(new Request(`${PREVIEW_MEDIA_ORIGIN}/missing/screen`))).status).toBe(404);
    expect((await serve(new Request(`${url}?t=1`))).status).toBe(404);
    expect((await serve(new Request(url, { method: 'POST' }))).status).toBe(405);
    expect(resolve).not.toHaveBeenCalled();
    expect((await serve(new Request(url))).status).toBe(404);
    expect(resolve).toHaveBeenCalledWith(ID, 'screen');
  });
});

describe('loadProjectPreview', () => {
  it('uses only named tracks and supplies pointer events, not keyboard data or absolute paths', async () => {
    const log = join(dir, 'synthetic.jsonl');
    const events = [
      { type: 'header', version: 1, capture: { kind: 'monitor', rect: { x: 0, y: 0, width: 1280, height: 720 } }, keyboard: true, dpiScale: 1 },
      { type: 'move', t: 0.2, x: 0.9, y: 0.1, outside: false },
      { type: 'key', t: 0.2, code: 'F24', action: 'down', mods: { ctrl: false, alt: false, shift: false, meta: false } },
      { type: 'cursorShape', t: 0.4, shape: 'ibeam' },
    ];
    await writeFile(log, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const result = await loadProjectPreview(ID, async (_id, key) => key === 'screen' ? media : key === 'inputLog' ? log : undefined);
    expect(result).toEqual({ ok: true, source: { screen: url, events: [events[1], events[3]] } });
  });

  it('keeps screen preview available without a readable input log', async () => {
    const result = await loadProjectPreview(ID, async (_id, key) => key === 'screen' ? media : undefined);
    expect(result).toMatchObject({ ok: true, source: { screen: url, events: [], notice: expect.any(String) } });
    expect(await loadProjectPreview(ID, async () => undefined)).toMatchObject({ ok: false });
  });
});
