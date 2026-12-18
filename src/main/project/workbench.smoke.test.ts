/**
 * Uses two generated source frames (light documentation page and dark editor), not a desktop
 * capture session. An optional output directory receives images from the actual Electron viewport.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createDefaultProject } from '../../domain/model';

const run = promisify(execFile);
const requireHere = createRequire(import.meta.url);
const enabled = process.env['FOCUSCAST_WORKBENCH_SMOKE'] === '1';

const light = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540" font-family="sans-serif">
<rect width="960" height="540" fill="#f5f7f7"/><rect width="960" height="45" fill="#e8eeee"/>
<g fill="#aebbb9"><circle cx="21" cy="22" r="4"/><circle cx="36" cy="22" r="4"/><circle cx="51" cy="22" r="4"/></g>
<rect x="130" y="10" width="700" height="25" rx="5" fill="#ffffff"/><text x="153" y="28" font-size="12" fill="#5f706d">docs.example.test / demo / signal-lab</text>
<rect y="46" width="184" height="494" fill="#ebefee"/>
<text x="23" y="87" font-size="17" font-weight="700" fill="#27423c">SIGNAL LAB</text>
<rect x="12" y="107" width="155" height="34" rx="5" fill="#d7e2df"/>
<g fill="#536661" font-size="14"><text x="26" y="129">Overview</text><text x="26" y="170">Measurements</text><text x="26" y="210">Experiments</text><text x="26" y="250">Files</text></g>
<text x="225" y="100" font-size="12" font-weight="bold" fill="#41635a">PROJECT / OVERVIEW</text>
<text x="225" y="145" font-size="34" font-weight="700" fill="#172c29">Sweep measurements</text>
<text x="225" y="180" font-size="15" fill="#536661">Recorded run 04 · Bench verification and notes</text>
<rect x="225" y="210" width="693" height="246" rx="10" fill="#fff" stroke="#d9e3e1"/>
<text x="250" y="244" font-size="15" font-weight="bold" fill="#294440">Voltage response</text>
<path d="M282 402H881M282 291V402M282 350H881M282 317H881" stroke="#dde6e3" fill="none"/>
<path d="M282 379 C335 374 356 338 393 330 S438 353 480 325 S510 295 542 307 S585 324 610 310 S668 296 690 303 S750 307 777 302 S839 307 881 302" stroke="#38806b" stroke-width="4" fill="none"/>
<text x="281" y="430" font-family="monospace" font-size="12" fill="#5b6f6b">0 ms</text><text x="845" y="430" font-family="monospace" font-size="12" fill="#5b6f6b">40 ms</text>
</svg>`;
const dark = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540" font-family="monospace">
<rect width="960" height="540" fill="#191d23"/><rect width="960" height="41" fill="#252a32"/>
<g font-size="13" fill="#c1ccd4"><text x="17" y="27">File   Edit   View   Run</text><text x="420" y="27">Signal Lab · Code</text></g>
<rect y="41" width="182" height="499" fill="#20242b"/><rect x="182" y="41" width="778" height="37" fill="#242934"/>
<rect x="182" y="41" width="151" height="37" fill="#191d23"/>
<text x="197" y="64" font-size="13" fill="#e0e6ea">capture.ts  ×</text>
<g fill="#a3b0bd" font-size="14"><text x="19" y="71">PROJECT FILES</text><text x="26" y="109">▾ scripts</text><text x="42" y="140">capture.ts</text><text x="42" y="171">math.ts</text><text x="42" y="202">README.md</text></g>
<path d="M0 516H960" stroke="#48525f"/><rect y="517" width="960" height="23" fill="#2b3844"/>
<text x="189" y="534" font-size="11" fill="#d5dee7">main       TypeScript                          UTF-8    LF</text>
<g fill="#617485" font-size="13"><text x="205" y="111">1</text><text x="205" y="141">2</text><text x="205" y="171">3</text><text x="205" y="201">4</text><text x="205" y="231">5</text><text x="205" y="261">6</text></g>
<rect x="234" y="184" width="704" height="25" fill="#222e39"/>
<g font-size="17"><text x="244" y="112" fill="#8396a5">// Calibrate the measurement cursor</text>
<text x="244" y="142" fill="#e3b879">export function <tspan fill="#9ecfc2">sample</tspan><tspan fill="#dee5ef">(t: number) {</tspan></text>
<text x="266" y="171" fill="#9ecfc2">const frame <tspan fill="#dee5ef">= camera.at(t)</tspan></text>
<text x="266" y="201" fill="#e4bc82">return <tspan fill="#dee5ef">frame.position</tspan></text>
<text x="244" y="231" fill="#dee5ef">}</text>
<text x="244" y="261" fill="#8396a5">// Output lives on a local timeline.</text></g>
<g fill="#384854"><rect x="858" y="89" width="65" height="3"/><rect x="858" y="95" width="38" height="3"/><rect x="858" y="101" width="57" height="3"/><rect x="858" y="107" width="50" height="3"/></g>
</svg>`;

const desk = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540" font-family="sans-serif">
<rect width="960" height="540" fill="#4e5854"/>
<rect x="0" y="499" width="960" height="41" fill="#30342f"/>
<g fill="#c9c2a2"><path d="M27 29h21l5 6h24v24H27z"/><path d="M27 105h21l5 6h24v24H27z"/></g>
<g fill="#f0e9d9" font-size="12"><text x="21" y="78">NOTES</text><text x="17" y="154">PROJECTS</text></g>
<g fill="#a5aca3"><rect rx="4" x="425" y="511" width="16" height="16"/><rect rx="4" x="451" y="511" width="16" height="16"/>
<rect rx="4" x="477" y="511" width="16" height="16"/><rect rx="4" x="503" y="511" width="16" height="16"/></g>
<text x="858" y="523" fill="#dfded4" font-size="12">12:34</text></svg>`;

it.runIf(enabled)('lays out actual Electron chrome with light and dark media and a narrow window', { timeout: 60_000 }, async () => {
  if (!existsSync('out/main/index.js')) throw Error('Run npm run build first');
  const dir = await mkdtemp(join(tmpdir(), 'focuscast-workbench-smoke-'));
  try {
    const project = join(dir,'Workbench Demo');
    await Promise.all([mkdir(join(project,'media'), {recursive:true}), mkdir(join(dir,'userdata')), mkdir(join(dir,'videos'))]);
    const ffmpeg = process.env['FOCUSCAST_SMOKE_FFMPEG'] ?? (process.platform === 'win32'
      ? resolve('resources','ffmpeg','ffmpeg.exe') : 'ffmpeg');
    const command = (args: string[]) => run(ffmpeg, ['-hide_banner','-loglevel','error','-nostdin','-y',...args], { timeout:20_000 });
    // The pinned Windows FFmpeg essentials build has no SVG decoder.
    const args = process.platform === 'linux' ? ['--ozone-platform=headless','--use-gl=angle',
      '--use-angle=swiftshader','--enable-unsafe-swiftshader'] : [];
    if (process.platform === 'linux' && process.env['FOCUSCAST_SMOKE_NO_SANDBOX'] === '1') args.push('--no-sandbox');
    if (process.env['FOCUSCAST_WORKBENCH_SCALE'] === '1.5') args.push('--force-device-scale-factor=1.5');
    await writeFile(join(dir, 'frames.json'), JSON.stringify({ light, dark, desk }));
    await run(requireHere('electron') as string, [...args, 'scripts/workbench-frames.cjs'], {
      env: { ...process.env, FOCUSCAST_WORKBENCH_FIXTURE: dir }, timeout: 20000, windowsHide: true,
    });
    for (const name of ['light', 'dark', 'desk']) {
      const png = join(dir, name + '.png');
      await command(['-loop','1','-framerate','30','-i',png,'-t','4','-vf','scale=960:540,setsar=1','-threads','2',
        '-c:v','libx264','-pix_fmt','yuv420p','-movflags','faststart',join(dir,name+'.mp4')]);
    }
    await writeFile(join(dir,'clip.txt'), "file 'light.mp4'\nfile 'dark.mp4'\nfile 'desk.mp4'\n");
    await command(['-f','concat','-safe','1','-i',join(dir,'clip.txt'),'-c','copy','-movflags','faststart',join(project,'media','screen.mp4')]);
    const styleProject = createDefaultProject({ duration:12, sourceFrame:{width:960,height:540},
      media:{screen:'media/screen.mp4'},inputLogRef:'events.jsonl' });
    styleProject.style.background = { type:'solid', color:'#252a2a' };
    styleProject.style.frame.padding = .018;
    if(process.env['FC_AUDIT_CONTROL_REVIEW']==='1') Object.assign(styleProject.style.cursor,
      {style:'ring',fill:'#FF6838',stroke:'#191510',shadow:.18,hotspot:{x:-.25,y:0}});

    styleProject.zoomSegments = [{ id:'synth-shot', start:.4,end:2.65,scale:1.25,enter:.4,exit:.5,easing:'easeInOut',
      origin:'manual',focusMode:'fixed',focus:{x:.5,y:.5} }];
    if (process.env['FOCUSCAST_STUDIO_MARKS'] === '1') Object.assign(styleProject, { manualMarkers: [3.035,8.522,8.584,8.647].map((t,i) =>
      ({ id:`mark-${i}`,t,label:`标记 ${i+1}` })) });
    await writeFile(join(project,'project.json'), JSON.stringify(styleProject));
    await writeFile(join(project,'events.jsonl'), JSON.stringify({
      type:'header',version:1,capture:{kind:'monitor',rect:{x:0,y:0,width:960,height:540}},keyboard:false,dpiScale:1,
    })+'\n');
    const screenshots = process.env['FOCUSCAST_WORKBENCH_SCREENSHOTS'];
    if (screenshots) await mkdir(screenshots, {recursive:true});
    const result = await new Promise<{stdout:string; stderr:string}>((ok, fail) => {
      const child = spawn(requireHere('electron') as string, [...args,'scripts/workbench-smoke-app.cjs'],
        { env:{...process.env, FOCUSCAST_WORKBENCH_FIXTURE:dir}, windowsHide:true });
      let stdout='', stderr='';
      const timer = setTimeout(() => child.kill(),45_000);
      child.stdout.on('data',(x:Buffer)=>stdout+=x);
      child.stderr.on('data',(x:Buffer)=>stderr+=x);
      child.on('error',(e)=>{ clearTimeout(timer); fail(e); });
      child.on('close',()=>{ clearTimeout(timer); ok({stdout,stderr}); });
    });
    expect(result.stdout, result.stderr).toContain('WORKBENCH_E2E_PASS');
    expect(result.stderr).not.toContain('WORKBENCH_E2E_FAIL');
    const evidence = result.stdout.match(/WORKBENCH_E2E_PASS (\{[^\n]+\})/)?.[1];
    expect(evidence).toBeDefined();
    if (evidence) {
      const actual = JSON.parse(evidence) as { dpr: number };
      if (process.env['FOCUSCAST_WORKBENCH_SCALE'] === '1.5') expect(actual.dpr).toBeCloseTo(1.5, 2);
      console.info('Workbench branding evidence:', evidence);
    }
    if (screenshots) expect(await readdir(screenshots)).toEqual(expect.arrayContaining([
      '01-capture-desk.png','02-editor-light.png','03-editor-dark.png','04-editor-compact.png','05-editor-plain.png',
      '06-compact-light.png','07-compact-dark.png','layout.json',
      '05-recording-route.png','06-keyboard-focus.png','brand-metrics.json',
    ]));
  } finally { await rm(dir,{recursive:true,force:true}); }
});
