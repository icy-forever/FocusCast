/** Actual Electron Studio and offscreen export without opening a recording source. */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import type { InputEvent } from '../../domain/input/events';
import { captureToSource } from '../../domain/coords';
import { sourceToCanvas } from '../../domain/layout';
import { createDefaultProject } from '../../domain/model';
import { buildProjectScene } from '../../render/projectScene';
import { computeFrameGeometry } from '../../render/math/geometry';

const enabled = process.env['FOCUSCAST_CURSOR_STUDIO_SMOKE'] === '1';
const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
  ? resolve('resources/ffmpeg/ffmpeg.exe') : 'ffmpeg');
const ffprobe = process.env['FOCUSCAST_SMOKE_FFPROBE'] ?? (process.platform === 'win32'
  ? resolve('resources/ffmpeg/ffprobe.exe') : 'ffprobe');
const run = promisify(execFile);
const here = createRequire(import.meta.url);
const sampleFrames = { mp4: [2, 12, 30], gif: [1, 6, 15] };
const cap = { width: 960, height: 540 };
const hit = { x: .49, y: .46 };
const finalColors = { fill: '#FF0044', stroke: '#0F0F10' };
const gapStart = .21, gapEnd = .31;

const slate = (dark: boolean) => `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
<rect width="960" height="540" fill="${dark ? '#1D2327' : '#EFEAE1'}"/>
<rect x="8" y="11" width="944" height="51" rx="7" fill="${dark ? '#2B353C' : '#DBE1D7'}"/>
<rect x="17" y="77" width="173" height="436" rx="5" fill="${dark ? '#293137' : '#E2E3DB'}"/>
<g fill="${dark ? '#E3EAEF' : '#3D4C42'}" font-family="sans-serif">
 <text x="30" y="45" font-size="20">${dark ? 'WORKSPACE / Build presets' : 'STUDIO LAB / Recording guide'}</text>
 <text x="30" y="111" font-size="16">${dark ? 'EXPLORER' : 'CONTENTS'}</text>
 <text x="33" y="153" font-size="13">${dark ? 'src / geometry' : 'Getting started'}</text>
 <text x="33" y="177" font-size="13">${dark ? 'cursor.ts' : 'Window selection'}</text>
 <text x="33" y="201" font-size="13">${dark ? 'track.ts' : 'Pointer presets'}</text>
 <text x="246" y="149" font-size="27">${dark ? 'function placeCursor()' : 'Adjust screen preferences'}</text>
 <text x="246" y="188" font-size="16">${dark ? 'Keep semantic cursor shapes in the output.' : 'Choose a source and confirm the visible region.'}</text>
 <text x="246" y="286" font-size="16">${dark ? 'const anchor = sourceToCanvas(point);' : 'Preview this same pointer across projects.'}</text>
 <text x="246" y="335" font-size="16">${dark ? 'return frame.withHotspot(anchor);' : 'Nothing in the trial is added to the recording.'}</text>
</g>
<rect x="396" y="224" width="150" height="49" rx="5" fill="${dark ? '#425650' : '#D2DCC8'}"/>
<text x="423" y="255" fill="${dark ? '#FFF' : '#203526'}" font-family="sans-serif" font-size="16">${dark ? 'Run tests' : 'Open settings'}</text>
<path d="M246 389H865M246 414H805M246 439H833" stroke="${dark ? '#38504C' : '#C2C8B9'}" stroke-width="4"/>
</svg>`;

it.runIf(enabled)('#25 Cursor Studio in actual Electron: trial, history, legacy save, cross-project preset and real media parity',
  { timeout: 170_000 }, async () => {
    if (!existsSync('out/main/index.js')) throw Error('Run npm run build first.');
    const temp = await mkdtemp(join(tmpdir(), 'focuscast-cursor-studio-'));
    try {
      const first = join(temp, '合成界面 · 练习工程');
      const second = join(temp, '合成界面 · 预设复用');
      const resources = join(temp, 'resources', 'ffmpeg');
      await Promise.all([mkdir(join(first, 'media'), { recursive: true }), mkdir(join(second, 'media'), { recursive: true }),
        mkdir(resources, { recursive: true })]);
      const bin = ffmpeg === 'ffmpeg' ? (await run('which', [ffmpeg])).stdout.trim() : resolve(ffmpeg);
      if (process.platform === 'win32') await copyFile(bin, join(resources, 'ffmpeg.exe'));
      else await symlink(bin, join(resources, 'ffmpeg.exe'));

      const args = process.platform === 'linux' ? ['--ozone-platform=headless', '--use-gl=angle',
        '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
      if (process.env['FOCUSCAST_SMOKE_NO_SANDBOX'] === '1' && process.platform === 'linux') args.push('--no-sandbox');
      const scale = process.env['FOCUSCAST_CURSOR_STUDIO_DPR'];
      if (scale === '1.5') args.push('--force-device-scale-factor=1.5');
      const electron = here('electron') as string;
      const env: NodeJS.ProcessEnv = { ...process.env, FOCUSCAST_WORKBENCH_FIXTURE: temp, FOCUSCAST_STUDIO_WORK: temp };
      delete env['FOCUSCAST_INPUT_PROBE']; delete env['FOCUSCAST_AV_PROBE'];
      await writeFile(join(temp, 'frames.json'), JSON.stringify({ light: slate(false), dark: slate(true) }));
      await run(electron, [...args, 'scripts/workbench-frames.cjs'], { env, timeout: 20_000, windowsHide: true });
      const media = (a: string[]) => run(ffmpeg, ['-v','error','-nostdin','-y',...a], { timeout: 25_000 });
      const originalGop = process.env['FOCUSCAST_CURSOR_STUDIO_GOP_FIXTURE'] === '1';
      const decodedFrameVariants = [];
      for (const tone of ['light', 'dark']) {
        // Isolate cursor/timing parity from compression changes between a static slate's I/P
        // frames. Other renderer smoke tests exercise changing decoded video; this one
        // deliberately establishes bit-identical decoded frames within each tone.
        const mp4 = join(temp,tone+'.mp4');
        await media(['-loop','1','-framerate','30','-i',join(temp,tone+'.png'),'-t','0.7','-threads','2',
          '-c:v','libx264','-pix_fmt','yuv420p',
          ...(originalGop ? ['-g','21','-keyint_min','21'] : ['-g','1','-qp','16']),
          '-movflags','faststart',mp4]);
        const { stdout } = await run(ffmpeg, ['-v','error','-i',mp4,'-f','framemd5','-']);
        const hashes = stdout.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').at(-1)?.trim());
        expect(hashes.length).toBeGreaterThanOrEqual(20);
        const variants = new Set(hashes).size;
        decodedFrameVariants.push({ tone, count: variants });
        if (!originalGop) expect(variants).toBe(1);
      }
      await writeFile(join(temp, 'clip.txt'), "file 'light.mp4'\nfile 'dark.mp4'\n");
      await media(['-f','concat','-safe','1','-i',join(temp,'clip.txt'),'-c','copy','-movflags','faststart',join(first,'media','screen.mp4')]);
      await copyFile(join(first,'media','screen.mp4'),join(second,'media','screen.mp4'));
      const project = createDefaultProject({ duration: 1.4, sourceFrame: cap, media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl' });
      project.style.background = { type: 'solid', color: '#1B1C19' };
      project.style.zoomMode = 'content';
      project.style.frame.padding = .016;
      project.style.cursor.idleHide.enabled = false;
      project.style.cursor.motionBlur = false;
      project.style.cursor.size = 3.437;
      project.style.clickEffect.leftColor = '#DFAE44';
      project.style.clickEffect.rightColor = '#BDCC77';
      project.crop = { left: .08, right: .08, top: .055, bottom: .055 };
      project.zoomSegments = [{ id: 'project-zoom', start: .12, end: 1.2, scale: 1.8, enter: .16, exit: .2,
        focusMode: 'fixed', focus: { x: .5, y: .5 }, origin: 'manual', easing: 'easeInOut' }];
      project.cutRanges = [{ id: 'cut', start: gapStart, end: gapEnd }];
      project.speedRanges = [{ id: 'speed', start: .9, end: 1.15, speed: 2 }];
      const moves: InputEvent[] = [
        { type: 'move', t: 0, x: .35, y: .29, outside: false },
        { type: 'move', t: .45, x: .43, y: .455, outside: false },
        { type: 'down', t: .5, ...hit, button: 'left', outside: false },
        { type: 'up', t: .7, ...hit, button: 'left', outside: false },
        { type: 'move', t: 1.05, x: .62, y: .49, outside: false },
        { type: 'down', t: 1.18, x: .68, y: .51, button: 'right', outside: false },
        { type: 'up', t: 1.24, x: .68, y: .51, button: 'right', outside: false },
        { type: 'down', t: 1.30, x: .04, y: .51, button: 'left', outside: false },
        { type: 'up', t: 1.32, x: .04, y: .51, button: 'left', outside: false },
        { type: 'move', t: 1.34, x: 1.04, y: .51, outside: true },
      ];
      const head = { type: 'header', version: 1, capture: { kind: 'monitor', rect: { x: 0, y: 0, ...cap } }, keyboard: false, dpiScale: 1 };
      const log = [head, ...moves].map((event) => JSON.stringify(event)).join('\n') + '\n';
      // No newer appearance keys in either fixture until actual app editing.
      await Promise.all([writeFile(join(first, 'project.json'), JSON.stringify(project)),
        writeFile(join(second, 'project.json'), JSON.stringify({ ...project, style: { ...project.style,
          cursor: { ...project.style.cursor, style: 'windows' }, background: { type: 'solid', color: '#353831' } } })),
        writeFile(join(first, 'events.jsonl'), log), writeFile(join(second, 'events.jsonl'), log)]);
      // Independent of UI interactions: expected geometry for the calibrated exact press.
      const expected = structuredClone(project);
      expected.style.cursor = { ...expected.style.cursor, size: 2.4, style: 'dot', ...finalColors,
        hotspot: { x: 2.75, y: -1.75 }, shadow: .37, press: .23 };
      const scene = buildProjectScene(expected, moves);
      const calibrations = [[.5, hit], [1.18, { x: .68, y: .51 }]] as const;
      const checks = calibrations.map(([source, click]) => {
        const frame = scene.frameAt(source, 1080, 'export');
        const position = sourceToCanvas(captureToSource(click, project.crop), frame.viewport, frame.layout, project.style.zoomMode);
        const { sourceToOutput } = computeFrameGeometry(frame.layout, frame.viewport, project.style.zoomMode);
        return { source, output: scene.time.toOutput(source), position,
          expectedHotspot: frame.pointer?.cursor?.appearance.hotspot,
          scale: { x: sourceToOutput.sx/frame.layout.sourceSize.width, y: sourceToOutput.sy/frame.layout.sourceSize.height } };
      });
      const frames = Object.fromEntries(Object.entries(sampleFrames).map(([fmt, f]) => [fmt,
        f.map((n) => [n, n/(fmt === 'mp4' ? 30 : 15), scene.time.toSource(n/(fmt === 'mp4' ? 30 : 15))])]));
      await writeFile(join(temp,'studio-fixture.json'), JSON.stringify({
        first, second, frames, checks, hidden: [1.30,1.34].map((source) => ({ source, output: scene.time.toOutput(source) })),
      }));
      const result = await new Promise<{stdout:string; stderr:string}>((ok, fail) => {
        const child = spawn(electron, [...args, 'scripts/cursor-studio-smoke.cjs'], { env, windowsHide: true });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => child.kill(), 120_000);
        child.stdout.on('data', (x: Buffer) => stdout += x);
        child.stderr.on('data', (x: Buffer) => stderr += x);
        child.on('error', (e) => { clearTimeout(timer); fail(e); });
        child.on('close', () => { clearTimeout(timer); ok({ stdout, stderr }); });
      });
      expect(result.stdout, result.stderr).toContain('CURSOR_STUDIO_E2E_PASS');
      expect(result.stderr).not.toContain('CURSOR_STUDIO_E2E_FAIL');
      const report = JSON.parse(await readFile(join(temp, 'studio-report.json'), 'utf8'));
      const encoded = await Promise.all((['mp4', 'gif'] as const).map(async (fmt) => {
        const path = join(temp, 'studio.' + fmt);
        const meta = JSON.parse((await run(ffprobe, ['-v','error','-show_streams','-show_format','-of','json',path])).stdout);
        expect(meta.streams[0]).toMatchObject({ width: 1920, height: 1080, codec_name: fmt === 'mp4' ? 'h264' : 'gif' });
        const fps = fmt === 'mp4' ? 30 : 15;
        expect(Math.abs(Number(meta.format.duration) - scene.time.totalOutput())).toBeLessThanOrEqual(1/fps+.015);
        await run(ffmpeg,['-v','error','-xerror','-threads','2','-i',path,'-f','null','-']);
        const n = sampleFrames[fmt][1]!;
        const { stdout } = await run(ffmpeg,
          ['-v','error','-i',path,'-vf',`select=eq(n\\,${n})`,'-frames:v','1','-pix_fmt','rgba','-threads','2','-f','rawvideo','-'],
          { encoding: 'buffer', maxBuffer: 13_000_000, timeout: 20_000 });
        const original = await readFile(join(temp, fmt + '-uncoded.rgba'));
        expect(stdout.byteLength).toBe(original.byteLength);
        let difference = 0, count = 0;
        for (let i = 0; i < stdout.length; i += 4 * 5) {
          difference += Math.abs(stdout[i]! - original[i]!) + Math.abs(stdout[i + 1]! - original[i + 1]!)
            + Math.abs(stdout[i + 2]! - original[i + 2]!);
          count += 3;
        }
        const mae = difference / count;
        expect(mae).toBeLessThan(20);
        return { format: fmt, duration: Number(meta.format.duration), codec: meta.streams[0].codec_name,
          sampleFrame: n, fullDecode: true, sampledRgbMae: Number(mae.toFixed(3)) };
      }));
      const output = process.env['FOCUSCAST_CURSOR_STUDIO_REPORTS'];
      if (output) {
        await mkdir(output, { recursive: true });
        for (const name of ['cursor-paper.png', 'cursor-graphite.png', 'cursor-live.png'])
          await copyFile(join(temp, name), join(output, name));
        await writeFile(join(output, 'cursor-studio.json'), JSON.stringify({ ...report, originalGop, decodedFrameVariants, encoded }, null, 2)+'\n');
      }
    } finally { await rm(temp, { recursive: true, force: true, maxRetries: 2 }); }
  });

