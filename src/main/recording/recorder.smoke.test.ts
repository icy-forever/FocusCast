/** Production renderer and native Electron toolbar, using only explicitly injected synthetic ports. */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'vite';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const requireHere = createRequire(import.meta.url);

it.runIf(process.env['FOCUSCAST_RECORDER_SMOKE'] === '1')(
  'runs the built recorder through window selection, overlays, timed markers, failed disk save and real Studio',
  { timeout: 89_000 }, async () => {
    if (!existsSync('out/main/index.js')) throw Error('Run npm run build first');
    const fixture = await mkdtemp(join(tmpdir(), 'focuscast-recorder-smoke-'));
    try {
      await Promise.all([mkdir(join(fixture,'userdata')), mkdir(join(fixture,'videos'))]);
      const screenshots = process.env['FOCUSCAST_RECORDER_SCREENSHOTS'];
      if (screenshots) await mkdir(screenshots, { recursive: true });
      const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
        ? resolve('resources/ffmpeg/ffmpeg.exe') : 'ffmpeg');
      await run(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size=640x360:rate=30',
        '-t','10','-threads','2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','faststart',join(fixture,'synthetic.mp4')]);
      await build({ configFile: false, logLevel: 'error', build: {
        ssr: resolve('scripts/recorder-smoke-adapter.ts'), outDir: fixture, emptyOutDir: false,
        rolldownOptions: { external: ['electron', 'koffi'], output: { format: 'cjs', entryFileNames: 'adapter.cjs' } },
      }, ssr: { noExternal: ['zod'] } });
      const args = process.platform === 'linux'
        ? ['--ozone-platform=headless', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
      if (process.platform === 'linux' && process.env['FOCUSCAST_SMOKE_NO_SANDBOX'] === '1') args.push('--no-sandbox');
      if (process.env['FOCUSCAST_RECORDER_SCALE'] === '1.5') args.push('--force-device-scale-factor=1.5');
      const env: NodeJS.ProcessEnv = { ...process.env, FOCUSCAST_RECORDER_FIXTURE: fixture };
      delete env['FOCUSCAST_INPUT_PROBE'];
      delete env['FOCUSCAST_AV_PROBE'];
      const result = await new Promise<{stdout: string; stderr: string}>((ok, fail) => {
        const child = spawn(requireHere('electron') as string, [...args, 'scripts/recorder-smoke-app.cjs'], { env, windowsHide: true });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => child.kill(), 82_000);
        child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
        child.stderr.on('data', (b: Buffer) => { stderr += b.toString(); });
        child.on('error', (error) => { clearTimeout(timer); fail(error); });
        child.on('close', () => { clearTimeout(timer); ok({ stdout, stderr }); });
      });
      expect(result.stdout, result.stderr).toContain('RECORDER_E2E_PASS');
      expect(result.stderr).not.toContain('RECORDER_E2E_FAIL');
    } finally { await rm(fixture, { recursive: true, force: true, maxRetries: 2 }); }
  },
);
