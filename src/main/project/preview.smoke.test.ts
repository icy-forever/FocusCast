/**
 * Opt in after npm run build: FOCUSCAST_PREVIEW_SMOKE=1 npm test -- src/main/project/preview.smoke.test.ts
 * Uses generated MP4 & pointer events, not a local recording, actual input or audio/video devices.
 */
import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createDefaultProject } from '../../domain/model';

const run = promisify(execFile);
const requireHere = createRequire(import.meta.url);
const enabled = process.env['FOCUSCAST_PREVIEW_SMOKE'] === '1';
const clipSmoke = process.env['FOCUSCAST_SMOKE_SPLIT'] === '1';
const assetSmoke = process.env['FOCUSCAST_SMOKE_ASSET'] === '1';
const catalogSmoke = process.env['FOCUSCAST_SMOKE_CATALOG'] === '1';
const presetSmoke = process.env['FOCUSCAST_SMOKE_PRESETS'] === '1';
const overlaySmoke = process.env['FOCUSCAST_SMOKE_OVERLAYS'] === '1';
const exportSmoke = process.env['FOCUSCAST_SMOKE_EXPORT'] === '1';

it.runIf(enabled)('opens an offline project, seeks to identical pixels, plays through a cut and closes', { timeout: 100000 }, async () => {
  if (!existsSync('out/main/index.js')) throw new Error('Run npm run build before the Electron preview smoke test');
  const dir = await mkdtemp(join(tmpdir(), 'focuscast-preview-smoke-'));
  const media = join(dir, 'media');
  await mkdir(media);
  await mkdir(join(dir, 'userdata'));
  const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
    ? resolve('resources', 'ffmpeg', 'ffmpeg.exe') : 'ffmpeg');
  try {
    if (exportSmoke || catalogSmoke) {
      const binary = ffmpeg === 'ffmpeg' ? (await run('which', [ffmpeg])).stdout.trim() : resolve(ffmpeg);
      const dir_ = join(dir, 'resources', 'ffmpeg');
      await mkdir(dir_, { recursive: true });
      const bin = join(dir_, 'ffmpeg.exe');
      if (process.platform === 'win32') await copyFile(binary, bin); else await symlink(binary, bin);
      if (catalogSmoke) {
        const probe = process.env['FOCUSCAST_SMOKE_FFPROBE'] ?? (process.platform === 'win32'
          ? resolve('resources', 'ffmpeg', 'ffprobe.exe') : (await run('which', ['ffprobe'])).stdout.trim());
        const staged = join(dir_, 'ffprobe.exe');
        if (process.platform === 'win32') await copyFile(probe, staged); else await symlink(probe, staged);
        const recoveryMedia = join(dir, 'videos','FocusCast','Projects','2026-12-15 18.00.00 合成断录','media');
        await mkdir(recoveryMedia, { recursive: true });
        const part = join(recoveryMedia,'screen_00000.mp4');
        await run(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size=128x96:rate=30','-t','1',
          '-c:v','libx264','-movflags','+frag_keyframe+empty_moov',part]);
        await copyFile(part, join(recoveryMedia,'screen_00001.mp4'));
        await writeFile(join(recoveryMedia,'screen_00002.mp4'),'corrupt tail');
      }
    }
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
      '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-movflags', '+faststart', join(media, 'screen.mp4')]);
    if (assetSmoke) await run(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i','color=c=magenta:size=240x160:rate=1',
      '-threads','1','-frames:v','1','-update','1',join(dir,'synthetic-background.png')]);
    if (overlaySmoke) await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi',
      '-i', 'color=c=blue:size=160x120:rate=30', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15',
      '-movflags', '+faststart', join(media, 'webcam.mp4')]);
    const p = createDefaultProject({ duration: 6, media: { screen: 'media/screen.mp4', ...(overlaySmoke && { webcam: 'media/webcam.mp4' }) },
      inputLogRef: 'events.jsonl', sourceFrame: { width: 320, height: 180 } });
    p.zoomSegments = [{ id: 'z', start: 0.5, end: 4.8, scale: 2, enter: 0.5, exit: 0.5,
      easing: 'easeInOut', origin: 'manual', focusMode: 'fixed', focus: { x: 0.76, y: 0.33 } }];
    p.cutRanges = [{ id: 'cut', start: 2.4, end: 3.4 }];
    p.speedRanges = [{ id: 'fast', start: 3.4, end: 5, speed: 2 }];
    if (overlaySmoke) p.style.keystroke.enabled = false;
    p.style.spotlight = { enabled: true, radius: 0.2, feather: 0.4, opacity: 0.55, scope: 'zoomOnly' };
    const events = [
      { type: 'header', version: 1, capture: { kind: 'monitor', rect: { x: 0, y: 0, width: 320, height: 180 } }, keyboard: overlaySmoke, dpiScale: 1 },
      { type: 'move', t: 0, x: 0.7, y: 0.3, outside: false },
      ...(overlaySmoke ? [{ type: 'key', t: 1.12, code: 'KeyQ', action: 'down', mods: { ctrl: true, alt: false, shift: false, meta: false } }] : []),
      { type: 'down', t: 1.31, button: 'left', x: 0.76, y: 0.33, outside: false },
      { type: 'cursorShape', t: 1.42, shape: 'hand' },
      { type: 'up', t: 1.6, button: 'left', x: 0.76, y: 0.33, outside: false },
    ];
    const fixtureProject = { ...p } as Record<string, unknown>;
    if (clipSmoke) { fixtureProject['formatVersion'] = 1; delete fixtureProject['videoSplits']; }
    await writeFile(join(dir, 'project.json'), JSON.stringify(fixtureProject));
    await writeFile(join(dir, 'events.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');

    const electron = requireHere('electron') as string;
    const args = process.platform === 'linux'
      ? ['--ozone-platform=headless', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
      : [];
    // The cloud sandbox may block Chromium's nested sandbox. Never use this flag for ordinary use.
    if (process.env['FOCUSCAST_SMOKE_NO_SANDBOX'] === '1' && process.platform === 'linux') args.push('--no-sandbox');
    const env: NodeJS.ProcessEnv = { ...process.env, FOCUSCAST_PREVIEW_FIXTURE: dir };
    delete env['FOCUSCAST_INPUT_PROBE'];
    delete env['FOCUSCAST_AV_PROBE'];
    const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>((ok, reject) => {
      const child = spawn(electron, [...args, 'scripts/preview-smoke-app.cjs'], { env, windowsHide: true });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill(), (exportSmoke || catalogSmoke || overlaySmoke || presetSmoke) ? 90000 : 30000);
      child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
      child.stderr.on('data', (b: Buffer) => { stderr += b.toString(); });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => { clearTimeout(timer); ok({ stdout, stderr, code }); });
    });
    expect(result.stdout, result.stderr).toContain('PREVIEW_E2E_PASS');
    expect(result.stdout, result.stderr).not.toContain('PREVIEW_E2E_FAIL');
    if (process.env['FOCUSCAST_SMOKE_OFFLINE'] === '1') expect(result.stdout, result.stderr).toContain('OFFLINE_E2E_PASS');
    if (clipSmoke) expect(result.stdout, result.stderr).toContain('SPLIT_E2E_PASS');
    if (assetSmoke) expect(result.stdout, result.stderr).toContain('ASSET_E2E_PASS');
    if (catalogSmoke) expect(result.stdout, result.stderr).toContain('CATALOG_E2E_PASS');
    if (presetSmoke) expect(result.stdout, result.stderr).toContain('PRESETS_E2E_PASS');
    if (overlaySmoke) expect(result.stdout, result.stderr).toContain('OVERLAYS_E2E_PASS');
    if (exportSmoke) {
      expect(result.stdout, result.stderr).toContain('EXPORT_E2E_PASS');
      const probe = process.env['FOCUSCAST_SMOKE_FFPROBE'] ?? (process.platform === 'win32'
        ? resolve('resources', 'ffmpeg', 'ffprobe.exe') : 'ffprobe');
      const inspect = async (ext: string) => JSON.parse((await run(probe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', join(dir, `FocusCast.${ext}`)])).stdout) as {
        streams: Array<{ codec_name: string; width?: number; height?: number; nb_frames?: string }>; format: { duration: string };
      };
      const mp4 = await inspect('mp4');
      expect(mp4.streams).toEqual(expect.arrayContaining([
        expect.objectContaining({ codec_name: 'h264', width: 1920, height: 1080 }),
        expect.objectContaining({ codec_name: 'aac' }),
      ]));
      expect(Math.abs(Number(mp4.format.duration) - 0.45)).toBeLessThanOrEqual(1 / 30);
      const gif = await inspect('gif');
      expect(gif.streams[0]).toMatchObject({ codec_name: 'gif', width: 320 });
      expect(Math.abs(Number(gif.format.duration) - 0.45)).toBeLessThanOrEqual(1 / 15);
      const files = await readdir(dir);
      expect(files).not.toContain('Cancelled.mp4');
      expect(files.some((x) => x.startsWith('.focuscast-export-'))).toBe(false);
    }
    // Linux headless may report the absent display after all assertions/cleanup have completed.
    const knownHeadlessExit = process.platform === 'linux' && /Couldn't find per display information/.test(result.stderr);
    expect(result.code === 0 || knownHeadlessExit, result.stderr).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 });
  }
});
