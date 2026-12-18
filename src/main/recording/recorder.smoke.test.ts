/** Production renderer and native Electron toolbar, using only explicitly injected synthetic ports. */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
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
  { timeout: 150_000 }, async () => {
    if (!existsSync('out/main/index.js')) throw Error('Run npm run build first');
    const fixture = await mkdtemp(join(tmpdir(), 'focuscast-recorder-smoke-'));
    try {
      await Promise.all([mkdir(join(fixture,'userdata')), mkdir(join(fixture,'videos'))]);
      const screenshots = process.env['FOCUSCAST_RECORDER_SCREENSHOTS'];
      if (screenshots) await mkdir(screenshots, { recursive: true });
      const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
        ? resolve('resources/ffmpeg/ffmpeg.exe') : 'ffmpeg');
      const fullChain=process.env['FOCUSCAST_INTEGRATED_CHAIN']==='1';
      if(fullChain) {
        const bin=ffmpeg==='ffmpeg'?(await run('which',['ffmpeg'])).stdout.trim():resolve(ffmpeg);
        await mkdir(join(fixture,'resources','ffmpeg'),{recursive:true});
        const target=join(fixture,'resources','ffmpeg','ffmpeg.exe');
        if(process.platform==='win32')await copyFile(bin,target);else await symlink(bin,target);
      }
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
        const timer = setTimeout(() => child.kill(), 140_000);
        child.stdout.on('data', (b: Buffer) => { stdout += b.toString(); });
        child.stderr.on('data', (b: Buffer) => { stderr += b.toString(); });
        child.on('error', (error) => { clearTimeout(timer); fail(error); });
        child.on('close', () => { clearTimeout(timer); ok({ stdout, stderr }); });
      });
      expect(result.stdout, result.stderr).toContain('RECORDER_E2E_PASS');
      expect(result.stderr).not.toContain('RECORDER_E2E_FAIL');
      if(fullChain){
        expect(JSON.parse(await readFile(join(fixture,'night-chain.json'),'utf8'))).toMatchObject({manualMarkers:5,toolRetained:true,style:'dart'});
        const fp=process.env['FOCUSCAST_SMOKE_FFPROBE'] ?? (process.platform==='win32'
          ? resolve('resources/ffmpeg/ffprobe.exe') : 'ffprobe');
        for(const [format,codec] of [['mp4','h264'],['gif','gif']]){
          const file=join(fixture,'Dotcue.'+format);
          const opened=JSON.parse((await run(fp,['-v','error','-show_streams','-show_format','-of','json',file])).stdout);
          expect(opened.streams[0]).toMatchObject({codec_type:'video',codec_name:codec});
          const audio=opened.streams.find((s:{codec_type:string})=>s.codec_type==='audio');
          // The established MP4 pipeline may carry synthesized silence, but no captured audio.
          if(audio){
            expect(format).toBe('mp4');
            expect(audio.codec_name).toBe('aac');
            const pcm=(await run(ffmpeg,['-v','error','-i',file,'-map','0:a:0','-c:a','pcm_s16le','-f','s16le','pipe:1'],
              {encoding:'buffer'})).stdout;
            expect(pcm.length).toBeGreaterThan(0);
            expect(pcm.every((n)=>n===0)).toBe(true);
          }
          expect(Math.abs(Number(opened.format.duration)-.85)).toBeLessThanOrEqual(.075);
          await run(ffmpeg,['-v','error','-xerror','-i',file,'-f','null','-']);
        }
      }
    } finally { await rm(fixture, { recursive: true, force: true, maxRetries: 2 }); }
  },
);
