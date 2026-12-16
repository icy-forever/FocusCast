/**
 * Opt in after npm run build: FOCUSCAST_PREVIEW_SMOKE=1 npm test -- src/main/project/preview.smoke.test.ts
 * Uses generated MP4 & pointer events, not a local recording, actual input or audio/video devices.
 */
import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createDefaultProject } from '../../domain/model';

const run = promisify(execFile);
const requireHere = createRequire(import.meta.url);
const enabled = process.env['FOCUSCAST_PREVIEW_SMOKE'] === '1';

it.runIf(enabled)('opens an offline project, seeks to identical pixels, plays through a cut and closes', { timeout: 45000 }, async () => {
  if (!existsSync('out/main/index.js')) throw new Error('Run npm run build before the Electron preview smoke test');
  const dir = await mkdtemp(join(tmpdir(), 'focuscast-preview-smoke-'));
  const media = join(dir, 'media');
  await mkdir(media);
  await mkdir(join(dir, 'userdata'));
  const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
    ? resolve('resources', 'ffmpeg', 'ffmpeg.exe') : 'ffmpeg');
  try {
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
      '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-movflags', '+faststart', join(media, 'screen.mp4')]);
    const p = createDefaultProject({ duration: 6, media: { screen: 'media/screen.mp4' },
      inputLogRef: 'events.jsonl', sourceFrame: { width: 320, height: 180 } });
    p.zoomSegments = [{ id: 'z', start: 0.5, end: 4.8, scale: 2, enter: 0.5, exit: 0.5,
      easing: 'easeInOut', origin: 'manual', focusMode: 'fixed', focus: { x: 0.76, y: 0.33 } }];
    p.cutRanges = [{ id: 'cut', start: 2.4, end: 3.4 }];
    p.speedRanges = [{ id: 'fast', start: 3.4, end: 5, speed: 2 }];
    p.style.spotlight = { enabled: true, radius: 0.2, feather: 0.4, opacity: 0.55, scope: 'zoomOnly' };
    const events = [
      { type: 'header', version: 1, capture: { kind: 'monitor', rect: { x: 0, y: 0, width: 320, height: 180 } }, keyboard: false, dpiScale: 1 },
      { type: 'move', t: 0, x: 0.7, y: 0.3, outside: false },
      { type: 'down', t: 1.31, button: 'left', x: 0.76, y: 0.33, outside: false },
      { type: 'cursorShape', t: 1.42, shape: 'hand' },
      { type: 'up', t: 1.6, button: 'left', x: 0.76, y: 0.33, outside: false },
    ];
    await writeFile(join(dir, 'project.json'), JSON.stringify(p));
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
      const timer = setTimeout(() => child.kill(), 30000);
      child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
      child.stderr.on('data', (b: Buffer) => { stderr += b.toString(); });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => { clearTimeout(timer); ok({ stdout, stderr, code }); });
    });
    expect(result.stdout, result.stderr).toContain('PREVIEW_E2E_PASS');
    expect(result.stdout, result.stderr).not.toContain('PREVIEW_E2E_FAIL');
    // Linux headless may report the absent display after all assertions/cleanup have completed.
    const knownHeadlessExit = process.platform === 'linux' && /Couldn't find per display information/.test(result.stderr);
    expect(result.code === 0 || knownHeadlessExit, result.stderr).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 });
  }
});
