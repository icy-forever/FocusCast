import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createDefaultProject } from '../../domain/model';
import { createProjectCatalog } from './catalog';
import { createProjectStore } from './store';

const run = promisify(execFile);
const demo = (duration: number) => createDefaultProject({ duration, sourceFrame: { width: 128, height: 96 },
  media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl' });

it('lists the 20 most recently edited projects and refuses unregistered or currently recording paths', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'focuscast-catalog-'));
  try {
    const root = path.join(dir, 'Projects');
    let busy = false;
    const trash: string[] = [];
    const catalog = createProjectCatalog({ root, recentFile: path.join(dir,'recent.json'),
      store: createProjectStore({ root }), ffmpeg: async () => '/unavailable/ffmpeg', recordingBusy: () => busy,
      trash: async (p) => { trash.push(p); } });
    for (let i = 0; i < 22; i++) {
      const project = path.join(root, `2026-12-14 12.00.${i.toString().padStart(2, '0')} 录屏`);
      await fs.mkdir(project, { recursive: true });
      const p = demo(4);
      p.cutRanges = [{ id: 'cut', start: .5, end: 1.5 }];
      await fs.writeFile(path.join(project, 'project.json'), JSON.stringify(p));
      await fs.utimes(path.join(project, 'project.json'), i + 10, i + 10);
    }
    const incomplete = path.join(root, '2026-12-15 17.00.00 断录');
    await fs.mkdir(path.join(incomplete, 'media'), { recursive: true });
    await fs.writeFile(path.join(incomplete, 'media', 'screen_00000.mp4'), 'synthetic header');
    const external = path.join(dir, 'external');
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, 'project.json'), JSON.stringify(demo(3)));
    await fs.utimes(path.join(external, 'project.json'), 100, 100);
    const state = await catalog.list();
    expect(state.recent).toHaveLength(20);
    expect(state.recent[0]).toMatchObject({ name: '2026-12-14 12.00.21 录屏', duration: 3 });
    expect(state.recover).toHaveLength(1);
    expect((await catalog.open(external)).ok).toBe(false);
    await catalog.remember(external);
    expect((await catalog.list()).recent[0]?.name).toBe('external');
    busy = true;
    expect(await catalog.discard(state.recover[0]!.id)).toBe(false);
    expect(trash).toEqual([]);
    expect((await catalog.list()).recover).toEqual([]);
    busy = false;
    const candidate = (await catalog.list()).recover[0]!;
    expect(await catalog.discard(candidate.id)).toBe(true);
    expect(trash).toEqual([incomplete]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

it('restores only flags whose source time matches a complete recovered media manifest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'focuscast-recover-markers-'));
  try {
    const root = path.join(dir, 'Projects');
    const candidate = path.join(root, '2026-12-17 17.00.00 合成断录');
    const media = path.join(candidate, 'media');
    await fs.mkdir(media, { recursive: true });
    await fs.writeFile(path.join(media,'screen.mp4'), 'stub: decoded by fixture probe');
    await fs.writeFile(path.join(media,'screen_capture.json'), JSON.stringify({ version: 1, screen: 'screen.mp4', fps: 30,
      runs: [{ sourceTimeStart: 0, mediaStart: 0, mediaDuration: 2, preroll: .3 },
        { sourceTimeStart: 1.9, mediaStart: 2, mediaDuration: 1, preroll: .1 }],
    }));
    const marks = [{id:'aligned-1',t:1.45,label:'已对齐 1'}, {id:'unknown-gap',t:1.83,label:'无法对齐'},
      {id:'aligned-2',t:2.63,label:'已对齐 2'}, {id:'past-video',t:3.2,label:'超出成片'}];
    const journal = marks.map((v) => JSON.stringify(v)).join('\n')+'\n';
    await fs.writeFile(path.join(candidate, 'recording-markers.jsonl'), journal);
    const catalog = createProjectCatalog({ root, recentFile: path.join(dir, 'recent.json'),
      store: createProjectStore({ root }), ffmpeg: async () => path.join(dir, 'no-runtime-ffmpeg'),
      recordingBusy: () => false, trash: async () => undefined,
      execute: async () => ({ stdout: JSON.stringify({ streams: [{width:640,height:360,duration:'3'}] }), stderr: '' }) });
    const result = await catalog.recover((await catalog.list()).recover[0]!.id);
    expect(result).toMatchObject({ ok: true, markerNotice: expect.stringContaining('无法'),
      opened: { ok: true, project: { manualMarkers: [marks[0],marks[2]] } } });
    expect(await fs.readFile(path.join(candidate,'recording-markers.jsonl'),'utf8')).toBe(journal);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

it.runIf(process.env['FOCUSCAST_RECOVERY_SMOKE'] === '1')(
  'recovers a valid MP4 from synthetic capture segments, preserves originals and ignores an incomplete ending',
  { timeout: 20_000 },
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'focuscast-recovery-'));
    try {
      const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
        ? path.resolve('resources/ffmpeg/ffmpeg.exe') : (await run('which', ['ffmpeg'])).stdout.trim());
      const root = path.join(dir, 'Projects');
      const candidate = path.join(root, '2026-12-15 17.00.00 断录');
      const media = path.join(candidate, 'media');
      await fs.mkdir(media, { recursive: true });
      for (const name of ['screen_00000.mp4','screen_00001.mp4']) {
        await run(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size=128x96:rate=30','-t','1',
          '-c:v','libx264','-pix_fmt','yuv420p','-movflags','+frag_keyframe+empty_moov', path.join(media,name)]);
      }
      const pieces = (await fs.readdir(media)).sort();
      for (const name of pieces) expect((await fs.stat(path.join(media,name))).size).toBeGreaterThan(100);
      const last = 'screen_00002.mp4';
      await fs.writeFile(path.join(media, last), 'not a complete MP4');
      await fs.writeFile(path.join(candidate, 'events.jsonl'), 'unmodified original input log');
      const journal = JSON.stringify({ id: 'unverified', label: '不猜测时序', t: 0.7 }) + '\n';
      await fs.writeFile(path.join(candidate, 'recording-markers.jsonl'), journal);
      const catalog = createProjectCatalog({ root, recentFile: path.join(dir, 'recent.json'),
        store: createProjectStore({ root }), ffmpeg: async () => ffmpeg, recordingBusy: () => false,
        trash: async () => { throw Error('test never discards'); } });
      const before = await catalog.list();
      expect(before.recover[0]?.segments).toBe(3);
      const result = await catalog.recover(before.recover[0]!.id);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok || !result.opened.ok) throw Error('Project did not open');
      const p = result.opened.project;
      expect(p.manualMarkers).toBeUndefined();
      expect(result.markerNotice).toContain('无法');
      expect(await fs.readFile(path.join(candidate, 'recording-markers.jsonl'), 'utf8')).toBe(journal);
      expect(p.duration).toBeCloseTo(2, 1);
      expect(p.media.screen).toMatch(/^media\/screen-recovered-.+\.mp4$/);
      expect(await fs.readFile(path.join(candidate,'events.jsonl'),'utf8')).toBe('unmodified original input log');
      expect((await fs.readdir(media)).sort()).toEqual(expect.arrayContaining([...pieces,last]));
      const after = await catalog.list();
      expect(after.recover).toEqual([]);
      expect(after.recent).toHaveLength(1);
      expect(await catalog.thumbnail(after.recent[0]!.id)).toMatch(/^data:image\/png;base64,/);
    } finally { await fs.rm(dir, { force: true, recursive: true }); }
  },
);
