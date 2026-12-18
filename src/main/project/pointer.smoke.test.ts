/** Real Electron, WebGL and local synthetic content. No desktop capture or A/V devices. */
import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createDefaultProject, type ZoomSegment } from '../../domain/model';

const run = promisify(execFile);
const local = createRequire(import.meta.url);
const enabled = process.env['FOCUSCAST_POINTER_SMOKE'] === '1';
const baseline = process.env['FOCUSCAST_POINTER_BASELINE'] === '1';
const syncPhases = process.env['FC_AUDIT_SYNC_PHASES'] === '1';
const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
  ? resolve('resources', 'ffmpeg', 'ffmpeg.exe') : 'ffmpeg');
const ffprobe = process.env['FOCUSCAST_SMOKE_FFPROBE'] ?? (process.platform === 'win32'
  ? resolve('resources', 'ffmpeg', 'ffprobe.exe') : 'ffprobe');

async function fixture(dir: string, duration: number): Promise<void> {
  await mkdir(join(dir, 'media'), { recursive: true });
  const staged = join(dir, 'resources', 'ffmpeg');
  await mkdir(staged, { recursive: true });
  const bin = ffmpeg === 'ffmpeg' ? (await run('which', [ffmpeg])).stdout.trim() : resolve(ffmpeg);
  if (process.platform === 'win32') await copyFile(bin, join(staged, 'ffmpeg.exe'));
  else await symlink(bin, join(staged, 'ffmpeg.exe'));

  // Repeated closed GOP slate via packet copies, not a screen recording.
  const short = join(dir, 'slate.mp4');
  await run(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i','testsrc=size=1920x1080:rate=30',
    ...(syncPhases ? ['-vf',"drawbox=x=8:y=8:w=48:h=48:color=black:t=fill,drawbox=x=8:y=8:w=48:h=48:color=white:t=fill:enable='lt(mod(t,1),0.100)'"] : []),
    '-t','6','-pix_fmt','yuv420p' ,'-threads','3','-c:v','libx264','-preset','fast','-crf','24','-g','30',
    '-keyint_min','30','-sc_threshold','0','-movflags','+faststart',short]);
  await run(ffmpeg, ['-v','error','-nostdin','-stream_loop','-1','-i',short,'-t',String(duration),
    '-c','copy','-movflags','+faststart',join(dir, 'media', 'screen.mp4')]);
  await run(ffmpeg, ['-v','error','-nostdin','-f','lavfi','-i',syncPhases
    ? "aevalsrc=0.42*sin(2*PI*440*t)*lt(mod(t\\,1)\\,0.100):s=16000"
    : 'sine=frequency=440:sample_rate=16000',
    '-t',String(duration),'-c:a','pcm_s16le',join(dir,'media','audio.wav')]);
  const project = createDefaultProject({ duration, sourceFrame: { width: 1920, height: 1080 },
    inputLogRef: 'events.jsonl', media: { screen: 'media/screen.mp4', audioSystem: 'media/audio.wav' } });
  project.style.aspect = '16:9';
  // Pin the cross-version measurement fixture; new project defaults may evolve.
  project.style.background = { type:'gradient', angle:140, blur:0, stops:[
    { color:'#1B1340',pos:0 },{ color:'#5B3FD6',pos:.5 },{ color:'#E77FB8',pos:1 },
  ] };
  project.style.cursor.size = 3.437;
  project.style.cursor.idleHide.enabled = false;
  project.style.cursor.motionBlur = false;
  project.style.spotlight.enabled = true;
  project.style.spotlight.scope = 'always';
  project.style.clickEffect.sound.enabled = false;
  const period = 6;
  project.zoomSegments = Array.from({ length: Math.floor(duration / period) }, (_, i): ZoomSegment => ({
    id: 'shot-'+i, start: i*period+.45, end: i*period+3.95,
    scale: 1.8, enter: .5, exit: .6, easing: 'easeInOut', origin: 'manual', focusMode: 'fixed', focus: { x: .55,y: .45 },
  }));
  const events: Array<Record<string, unknown>> = [
    { type: 'header', version: 1, capture: { kind: 'monitor', rect: { x: 0,y: 0,width: 1920,height: 1080 } }, keyboard: false, dpiScale: 1 },
  ];
  for (let i=0;i<duration*25;i++) {
    const t = i/25;
    const x = .55 + (t<2 ? 0 : .14*Math.sin(t)), y = .45 + (t<2 ? 0 : .16*Math.sin(t*2));
    events.push({ type: 'move', t, x, y, outside: false });
    if (i % 75 === 25) events.push({ type:'down', t:t+.001, button:'left', x,y,outside:false },
      { type:'up', t:t+.025, button:'left', x,y,outside:false });
  }
  await writeFile(join(dir,'project.json'), JSON.stringify(project));
  await writeFile(join(dir,'events.jsonl'), events.map(x=>JSON.stringify(x)).join('\n')+'\n');
}

for (const [label, length, w, h] of [['short',8,1440,900], ['long',600,960,600]] as const) {
  it.runIf(enabled)(`#22 ${label}: real app pointer, saves and performance (synthetic)`, { timeout: 180000 }, async () => {
    if (!existsSync('out/main/index.js')) throw new Error('Run npm run build first.');
    const output = process.env['FOCUSCAST_POINTER_REPORTS'];
    const temp = await mkdtemp(join(tmpdir(), 'focuscast-pointer-'));
    const dir = join(temp, label === 'short' ? '合成演示 · 8 秒' : '合成演示 · 10 分钟');
    try {
      await fixture(dir,length);
      const electron = local('electron') as string;
      const args = process.platform === 'linux'
        ? ['--ozone-platform=headless','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] : [];
      if (process.env['FOCUSCAST_SMOKE_NO_SANDBOX'] === '1' && process.platform === 'linux') args.push('--no-sandbox');
      const env: NodeJS.ProcessEnv = { ...process.env, FOCUSCAST_POINTER_WORK: dir, FOCUSCAST_POINTER_CASE: label,
        FOCUSCAST_POINTER_SIZE: `${w},${h}`, FOCUSCAST_POINTER_EXPORT: !baseline && label==='short' ? '1' : '0' };
      delete env['FOCUSCAST_INPUT_PROBE']; delete env['FOCUSCAST_AV_PROBE'];
      const launch = (environment: NodeJS.ProcessEnv) => new Promise<{ code: number | null; stdout: string; stderr: string }>((done, fail) => {
        const p = spawn(electron,[...args,'scripts/preview-pointer-smoke.cjs'],{env:environment,windowsHide:true});
        const timeout = setTimeout(()=>p.kill(),145000);
        let stdout='',stderr='';
        p.stdout.on('data',(b:Buffer)=>{ stdout+=b; });
        p.stderr.on('data',(b:Buffer)=>{ stderr+=b; });
        p.on('error',fail);
        p.on('close',(code)=>{clearTimeout(timeout);done({code,stdout,stderr});});
      });
      const result = await launch(env);
      if (env['FC_AUDIT_NATIVE_CLOSE']==='1' && label==='short') {
        expect(result.stderr).not.toContain('POINTER_E2E_FAIL');
        const audit = JSON.parse(await readFile(join(dir,'native-close.json'),'utf8'));
        console.info('NATIVE_CLOSE',JSON.stringify(audit));
        expect(audit).toMatchObject({initial:3.437,visible:3.537,rejectedStillVisible:3.537,homeBlocked:true});
        expect(audit.steps).toEqual([
          ...['blocked-home','native-close-blocked','native-close-canceled','app-quit-blocked','retry-still-blocked']
            .map(phase=>({phase,disk:3.437,destroyed:false})),
          ...['window-closed','will-quit','quit'].map(phase=>({phase,disk:3.537,destroyed:true})),
        ]);
        const reopen = await launch({ ...env, FC_AUDIT_NATIVE_REOPEN:'1' });
        expect(reopen.stdout,reopen.stderr).toContain('NATIVE_REOPEN_PASS 3.537');
        if(output) {
          await mkdir(output,{recursive:true});
          await writeFile(join(output,'native-close.json'), JSON.stringify({...audit,reopen:3.537},null,2)+'\n');
        }
        return;
      }
      if(syncPhases) {
        expect(result.stdout,result.stderr).toContain('SYNC_PHASES_PASS');
        const json=JSON.parse(await readFile(join(dir,'sync-phases.json'),'utf8'));
        // Confirm that the authored synthetic visual/audio markers are actually encoded on the
        // same second, not just two constant tracks. This is not a display/loopback latency test.
        const video=join(dir,'media','screen.mp4'), audio=join(dir,'media','audio.wav');
        const luminance=async(s:string)=> (await run(ffmpeg,['-v','error','-ss',s,'-i',video,'-vf','crop=24:24:12:12,format=gray','-frames:v','1','-f','rawvideo','pipe:1'],{encoding:'buffer'})).stdout;
        const ampt=async(s:string)=> (await run(ffmpeg,['-v','error','-ss',s,'-i',audio,'-t','0.035','-f','s16le','pipe:1'],{encoding:'buffer'})).stdout;
        const bright=await luminance('2.05'), dark=await luminance('2.30'), tone=await ampt('2.05'), idle=await ampt('2.30');
        expect(bright[100]).toBeGreaterThan(225);
        expect(dark[100]).toBeLessThan(25);
        expect(tone.some(x=>x!==0)).toBe(true);
        expect(idle.every(x=>x===0)).toBe(true);
        for(const name of ['start','seek','resume','steady']) expect(json.phases[name].frames).toBeGreaterThan(0);
        if(output) {
          await mkdir(output,{recursive:true});
          await writeFile(join(output,`sync-${process.env['FC_AUDIT_SYNC_REFERENCE']==='1'?'before':'after'}-${label}.json`),
            JSON.stringify({...json,fixtureMarkersEncodedTogether:true},null,2)+'\n');
        }
        return;
      }
      expect(result.stdout, result.stderr).toContain('POINTER_E2E_PASS');
      const headless = process.platform==='linux' && result.stderr.includes("Couldn't find per display information");
      expect(result.code === 0 || headless,result.stderr).toBe(true);
      const report = JSON.parse(await readFile(join(dir,'pointer-report.json'),'utf8'));
      if (!baseline && label==='short') {
        const inspect=async (name:string) => JSON.parse((await run(ffprobe,['-v','error','-show_streams','-show_format','-of','json',join(dir,name)])).stdout);
        const {mp4: mp4Name,gif: gifName}=report.export.files as Record<'mp4'|'gif',string>;
        expect(mp4Name).toMatch(/^(FocusCast|Dotcue)\.mp4$/);
        expect(gifName).toMatch(/^(FocusCast|Dotcue)\.gif$/);
        const mp4=await inspect(mp4Name);
        expect(mp4.streams).toEqual(expect.arrayContaining([expect.objectContaining({codec_name:'h264',width:1920,height:1080}),
          expect.objectContaining({codec_name:'aac'})]));
        expect(Math.abs(Number(mp4.format.duration)-.6)).toBeLessThanOrEqual(1/30+.002);
        const gif=await inspect(gifName);
        expect(gif.streams[0]).toMatchObject({codec_name:'gif',width:1920,height:1080});
        expect(Math.abs(Number(gif.format.duration)-.6)).toBeLessThanOrEqual(1/15+.004);
        // Check full media decodability as well as the container's header claims.
        for(const file of [mp4Name,gifName]) {
          await run(ffmpeg,['-v','error','-xerror','-threads','2','-i',join(dir,file),'-f','null','-']);
        }
        report.formats={fullyDecoded:true,mp4: 'H.264/AAC 1920×1080',gif: 'GIF 1920×1080',mp4Seconds:Number(mp4.format.duration),gifSeconds:Number(gif.format.duration)};
      }
      if(output) {
        await mkdir(output,{recursive:true});
        await writeFile(join(output,`${baseline?'base':'impl'}-${label}.json`),JSON.stringify(report,null,2)+'\n');
        if(!baseline)for(const png of ['size','editor']) {
          const src=join(dir,`${png}.png`);
          if(existsSync(src))await copyFile(src,join(output,`${label}-${png}.png`));
        }
      }
    } finally {
      await rm(temp,{ recursive:true,force:true,maxRetries:3 });
    }
  });
}
