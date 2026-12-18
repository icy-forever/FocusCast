/* Real Electron UI/IPC, but solely a throwaway synthetic fixture. */
const { app, desktopCapturer, dialog, ipcMain, session } = require('electron');
const { join, resolve, basename } = require('node:path');
const { readFile, writeFile, readdir } = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');

const dir = process.env.FOCUSCAST_POINTER_WORK;
if (!dir || !process.env.FOCUSCAST_POINTER_CASE || process.env.FOCUSCAST_INPUT_PROBE || process.env.FOCUSCAST_AV_PROBE)
  throw Error('Synthetic pointer harness only');
const baseline = process.env.FOCUSCAST_POINTER_BASELINE === '1';
const auditClose = process.env.FC_AUDIT_NATIVE_CLOSE === '1' && process.env.FOCUSCAST_POINTER_CASE === 'short';
const auditReopen = process.env.FC_AUDIT_NATIVE_REOPEN === '1';
const closeAudit = auditClose && !auditReopen ? require('./close-audit.cjs').installCloseAudit({ app, dialog, dir }) : undefined;
const shouldExport = process.env.FOCUSCAST_POINTER_EXPORT === '1';
const dimensions = process.env.FOCUSCAST_POINTER_SIZE.split(',').map(Number);
const begun = Date.now();
app.setPath('userData', join(dir,'userdata'));
app.getAppPath = () => dir;
desktopCapturer.getSources = async () => [];
dialog.showOpenDialog = async () => ({ canceled:false,filePaths:[dir] });
let cancelledName = false;
const exportedNames = {};
dialog.showSaveDialog = async (_window, opt) => {
  const file = cancelledName ? 'Cancelled.mp4' : basename(opt.defaultPath);
  if (!cancelledName) exportedNames[format]=file;
  return { canceled:false,filePath:join(dir,file) };
};
// Opt-in regression checks for #28. Only the real synthetic project is touched.
const faults = !baseline && process.env.FOCUSCAST_SAVE_FAULTS === '1';
const probeRetry = faults && process.env.FOCUSCAST_POINTER_CASE === 'long';
let delayRetry = false, diskBlocked = false, dialogsWhileBlocked = 0;
const syntheticDialog = dialog.showSaveDialog;
dialog.showSaveDialog = async (...args) => {
  if (!diskBlocked) return syntheticDialog(...args);
  dialogsWhileBlocked++;
  return { canceled: true };
};
const cuts = .6, trim = 1.013, frames = [0,4,8];
const rgba = { mp4: {}, gif: {} };
let format = 'mp4', saveCount = 0, failSave = false, outbound = 0, watching = false;
const savedSizes = [];
const nativeHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => nativeHandle(channel, async (event, ...args) => {
  if (channel==='project:update') {
    saveCount++;
    savedSizes.push(args[1].style.cursor.size);
    if (delayRetry) { delayRetry = false; await sleep(1800); }
    if (failSave && probeRetry) delayRetry = true;
    if (failSave) { failSave = false; return { ok:false, errors:[{ message:'合成写入失败：用于验证重试' }] }; }
  }
  if (channel==='export:workerFrame' && frames.includes(args[0]) && !rgba[format][args[0]]) {
    let hash = 2166136261;
    for (const value of args[1]) hash = Math.imul(hash ^ value, 16777619);
    rgba[format][args[0]] = hash;
  }
  return handler(event,...args);
});
void app.whenReady().then(() => {
  const request = session.defaultSession.webRequest;
  const original = request.onBeforeRequest.bind(request);
  request.onBeforeRequest = (listener) => {
    watching = true;
    return original((details, callback) => {
      const target = new URL(details.url);
      if (/^(?:https?|wss?|ftp):$/.test(target.protocol) || (target.protocol==='file:' && target.host)) outbound++;
      listener(details,callback);
    });
  };
});

const sleep = ms => new Promise(r=>setTimeout(r,ms));
const round = n => +n.toFixed(2);
function distribution(xs) {
  const seq = xs.slice().sort((a,b)=>a-b), at = p => round(seq[Math.ceil(p*seq.length)-1]);
  return seq.length ? { n:seq.length,p50:at(.5),p95:at(.95),max:at(1) } : { n:0 };
}
function processSample() {
  const rows = app.getAppMetrics();
  let rss = 0, found = 0;
  for (const row of rows) {
    try {
      const m = readFileSync('/proc/'+row.pid+'/status','utf8').match(/^VmRSS:\s+(\d+)/m);
      if(m) { rss+=+m[1]; found++; }
    } catch {}
  }
  return { cpuPercent:round(rows.reduce((s,p)=>s+(p.cpu.percentCPUUsage||0),0)),
    aggregateRssMiB:found ? round(rss/1024) : null, processes:rows.length };
}

function installMetrics() {
  const counters = {};
  const draws = [];
  const tracks = [];
  const get = globalThis.HTMLCanvasElement.prototype.getContext;
  globalThis.HTMLCanvasElement.prototype.getContext = function(type, attrs) {
    if (type !== 'webgl2' || !attrs) return get.call(this,type,attrs);
    // Preserve drawing buffer only in this synthetic harness for later exact readback.
    // Cursor Studio's on-demand scratch canvas is independent of the real player.
    if (this.closest('.project-preview__stage')) counters.glRequests = (counters.glRequests||0)+1;
    return get.call(this,type,{...attrs,preserveDrawingBuffer:true});
  };
  const OriginalAudio = globalThis.Audio;
  globalThis.Audio = new Proxy(OriginalAudio, { construct(b,args) {
    const track = Reflect.construct(b,args);
    tracks.push(track);
    counters.audio = (counters.audio||0)+1;
    return track;
  }});
  globalThis.__focuscastPointerMetric = (name,data) => {
    counters[name] = (counters[name]||0)+1;
    if (name !== 'paint') return;
    const now = performance.now(), audio = tracks.at(-1);
    const drift = audio && !audio.paused && !audio.seeking && audio.readyState>=2 && data.mediaTime!==null
      ? Math.abs((audio.currentTime-data.mediaTime)*1000) : null;
    draws.push({...data,now,drift});
    if(draws.length>6000)draws.shift();
    // Optional forced slowdown is separate from the reported normal performance samples.
    if (window.fc22Slow) while (performance.now()-now<32) {}
  };
  globalThis.fc22 = {draws,counters,events:{},pointer:0,lastInputs:[]};
  for(const key of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','blur','keydown']) {
    document.addEventListener(key,e=>{
      fc22.events[key]=performance.now();if(e.pointerId)fc22.pointer=e.pointerId;
      fc22.lastInputs.push({key,target:e.target?.tagName, cls:typeof e.target?.className==='string'?e.target.className:'',
        x:e.clientX,y:e.clientY,p:e.pointerId,b:e.button,bs:e.buttons,shift:e.shiftKey});
      if(fc22.lastInputs.length>20)fc22.lastInputs.shift();
    },true);
  }
}

let first = true;
app.on('browser-window-created', (_event, win) => {
  if (!first) return;
  first = false;
  const wc = win.webContents, errors=[];
  wc.setBackgroundThrottling(false);
  wc.on('console-message', (entry) => { if(entry.level==='error')errors.push(entry.message); });
  wc.once('did-finish-load', async () => {
    const e = s => wc.executeJavaScript(s,true);
    const watch=async (s, timeout=10000)=>{
      const end=Date.now()+timeout;
      while(Date.now()<end){
        const v=await e(s);
        if(v)return v;
        await sleep(24);
      }
      throw Error('Timed out: '+s+' '+JSON.stringify(await e(`({
        status:document.body.innerText.slice(-280), size:document.querySelector('.editable-number__slider')?.value,
        at:document.querySelector('.project-preview__decoder')?.currentTime,events:window.fc22?.lastInputs.slice(-6)
      })`)));
    };
    const button=label => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim().replace(/…$/,'')===${JSON.stringify(label.replace(/…$/,''))})`;
    const click = label=>e(`${button(label)}.click()`);
    const out = ()=>JSON.parse(readFileSync(join(dir,'project.json'),'utf8')).style.cursor.size;
    const progress = ()=>e("document.querySelector('.project-preview__decoder')?.currentTime");
    const seeking = '.project-preview__seek input';
    const input = '.editable-number__slider';
    const rail = '.editable-number__rail';
    const get = sel=>`document.querySelector(${JSON.stringify(sel)})`;
    const seek=async (output, source=output)=>{
      await e(`(()=>{const n=${get(seeking)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(n,String(${output}));
        n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      await watch(`Math.abs(Number(document.querySelector('.project-preview__stage canvas').dataset.sourceTime)-${source})<.002 &&
        !document.querySelector('.project-preview__decoder').seeking`);
    };
    const canvasHashCode=`(()=>{
      const c=document.querySelector('.project-preview__stage canvas'), gl=c.getContext('webgl2');
      const pixels=new Uint8Array(c.width*c.height*4);
      gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let hash=2166136261;
      for(let y=c.height-1;y>=0;y--)for(let x=0;x<c.width*4;x++)hash=Math.imul(hash^pixels[y*c.width*4+x],16777619);
      return hash
    })()`;
    const canvasHash=()=>e(canvasHashCode);
    const epoch=()=>e('performance.now()');
    const counts=()=>e('({...fc22.counters})');
    const delta=(after,before)=>Object.fromEntries(['scene','cursorTrack','camera','compositor','transport','audio','glRequests'].map(
      k=>[k, (after[k]||0)-(before[k]||0)]));
    const since=(size,t)=>e(`fc22.draws.find(d=>d.now>=${t} && d.size===${size} && d.drawn!==null)?.now ?? null`);
    const paint=async (size,t)=>watch(`fc22.draws.find(d=>d.now>=${t} && d.size===${size} && d.drawn!==null)`);
    const atPlay=async()=>{
      if(!await e(`Boolean(${button('暂停')})`))await click('播放');
      await watch('!document.querySelector(".project-preview__decoder").paused');
    };
    const pause=async()=>{if(await e(`Boolean(${button('暂停')})`))await click('暂停');};

    const cdp=(method, params)=>wc.debugger.sendCommand(method,params);
    const event=(type,x,y,mods=0)=>cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',force:type==='mouseReleased'?0:.5,
      buttons:type==='mouseReleased'?0:1,modifiers:mods,clickCount:1});
    const point=async()=>{
      await e(`${get(input)}.scrollIntoView({block:'nearest'})`);
      return e(`(()=>{const b=${get(input)}.getBoundingClientRect();const x=b.left+b.width*.62,y=b.top+b.height/2;
        if(document.elementFromPoint(x,y)!==${get(rail)})throw Error('Pointer hit '+document.elementFromPoint(x,y)?.outerHTML.slice(0,140)+' at '+[x,y,b.width]);
        return [b.left,y,b.width]})()`);
    };
    const key=async (key, option={})=>{
      const mapped = { z:'KeyZ', y:'KeyY', Enter:'Enter', Escape:'Escape', ArrowRight:'ArrowRight' };
      const vk = { z:90,y:89,Enter:13,Escape:27,ArrowRight:39 };
      await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code:mapped[key]||key,windowsVirtualKeyCode:vk[key],...option});
      await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code:mapped[key]||key,windowsVirtualKeyCode:vk[key],...option});
    };
    const studioTool=async(name)=>{
      const selector=`[...document.querySelectorAll('.studio-rail button')].find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
      if(await e(`Boolean(${selector}) && ${selector}.getAttribute('aria-pressed')!=='true'`))await e(`${selector}.click()`);
    };
    const exportDefault=()=>e("document.querySelector('.export-panel') && document.querySelector('.export-panel').open");
    const sliderValue=()=>e(`+${get(input)}.value`);
    const oldField=`[...document.querySelectorAll('label')].find(l=>l.textContent.trim()==='光标大小')?.querySelector('input[type="number"]')`;
    const timings={};
    const captures={};
    try {
      win.setContentSize(...dimensions);
      await e(`(${installMetrics.toString()})()`);
      wc.debugger.attach('1.3');
      await watch(`Boolean(${button('打开工程')})`);
      const entryMs=Date.now()-begun, openedAt=await epoch();
      await click('打开工程');
      await watch(`document.querySelector('.project-preview__stage canvas')?.dataset.sourceTime!==undefined`);
      const firstMs=round(await epoch()-openedAt);
      const instrumented=Boolean((await counts()).scene), startSize=3.437;
      const info=await e("({ viewport:[innerWidth,innerHeight], dpr:devicePixelRatio, renderer:navigator.userAgent.includes('Windows')?'Windows Chromium':'Chromium' })");
      assert.deepEqual(info.viewport,dimensions);
      async function performanceWindow(play) {
        const before=await epoch(), start=await e('(()=>{const v=document.querySelector(".project-preview__decoder").getVideoPlaybackQuality();return { totalVideoFrames:v.totalVideoFrames,droppedVideoFrames:v.droppedVideoFrames }})()');
        processSample();
        await sleep(2400);
        const metric=processSample(), after=await epoch();
        const end=await e('(()=>{const v=document.querySelector(".project-preview__decoder").getVideoPlaybackQuality();return { totalVideoFrames:v.totalVideoFrames,droppedVideoFrames:v.droppedVideoFrames }})()');
        const draws=await e(`fc22.draws.filter(d=>d.now>=${before}&&d.now<=${after})`);
        return { ...metric, windowMs:round(after-before), draws:draws.length,
          fps:round(1000*draws.length/(after-before)),
          decodedFrames:end.totalVideoFrames-start.totalVideoFrames,
          decoderDrops:end.droppedVideoFrames-start.droppedVideoFrames,
          tiers:[...new Set(draws.map(d=>d.shortEdge))],
          mediaClockDriftMs:play?distribution(draws.map(d=>d.drift).filter(v=>v!==null)):{n:0} };
      }
      if (auditClose || auditReopen) {
        await studioTool('指针');
        await watch(`Boolean(${get(input)})`);
        if (auditReopen) {
          assert.equal(out(),3.537);
          assert.equal(await sliderValue(),3.537);
          console.info('NATIVE_REOPEN_PASS 3.537');
          process.exit(0);
        }
        await closeAudit({win,out,watch,readSlider:sliderValue,
          saveCount:()=>saveCount,setRejectUpdate:()=>{failSave=true;},
          focus:()=>e(`${get(input)}.focus()`),key,click,e});
        return;
      }
      const mid=process.env.FOCUSCAST_POINTER_CASE==='long' ? 300.24 : .24;
      if(process.env.FC_AUDIT_SYNC_PHASES==='1') {
        assert.ok(instrumented,'Run the copy-only performance instrumentation first');
        await seek(mid);
        const long=process.env.FOCUSCAST_POINTER_CASE==='long';
        const phases={};
        const phase=async (name,action,waitMs)=>{
          const from=await epoch();
          await action();
          await sleep(waitMs);
          const until=await epoch();
          const window=await e(`fc22.draws.filter(d=>d.now>=${from}&&d.now<=${until})`);
          const rendered=window.map(d=>d.drift).filter(v=>v!==null);
          phases[name]={ms:round(until-from),frames:window.length,
            firstSampleMs:window.find(d=>d.drift!==null) ? round(window.find(d=>d.drift!==null).now-from):null,
            elementClocksMs:distribution(rendered),over40:rendered.filter(v=>v>40).length,
            decodedMediaStart:window[0]?.mediaTime ?? null, decodedMediaEnd:window.at(-1)?.mediaTime ?? null};
        };
        await phase('start',atPlay,1100);
        await phase('seek',()=>seek(long?301.24:2.24),1100);
        await pause(); await sleep(220);
        await phase('resume',atPlay,1100);
        if(long) await sleep(9500); // steady spans start-up tails separately.
        await phase('steady',async()=>{},long?6200:1250);
        await pause();
        const report={source:'coded synthetic flash and tone per second',case:process.env.FOCUSCAST_POINTER_CASE,
          timesAre:'abs(audio.currentTime - video.currentTime) sampled at compositor return, not hardware display/audio arrival', ...info, phases};
        await writeFile(join(dir,'sync-phases.json'),JSON.stringify(report,null,2));
        console.log('SYNC_PHASES_PASS',JSON.stringify(report));
        process.exit(0);
      }

      await seek(mid);
      const idle=await performanceWindow(false);
      await atPlay();
      const playing=await performanceWindow(true);
      await pause();
      await seek(mid);
      if (baseline) {
        assert.equal(await e(`Boolean(${get(input)})`),false);
        await e("Array.from(document.querySelectorAll('details')).find(d=>d.firstElementChild.textContent==='画面风格与镜头细节').open=true");
        const used=await counts(), saves=saveCount, ms=[];
        const n=12;
        for(let i=0;i<n;i++){
          const target=1.7+i/10,t=await epoch();
          if(i===0)await atPlay();
          const actual=await e(`(()=>{ const field=${oldField};field.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,String(${target}));field.blur();return fc22.events.blur;
          })()`);
          if (instrumented) ms.push((await paint(target,actual??t)).now-(actual??t));
        }
        assert.equal(saveCount-saves,n);
        captures.oldNumber={latencyMs:distribution(ms),resourceBuilds:delta(await counts(),used),updates:saveCount-saves,
          firstCommitPaused:await e('document.querySelector(".project-preview__decoder").paused')};
      }else{
        await studioTool('指针');
        if (await e("Boolean(document.querySelector('.cursor-studio__trial canvas'))")) {
          // Measure the edit, not the creation of this separate opt-in preview surface.
          await watch("Boolean(document.querySelector('.cursor-studio__trial canvas[data-trial-frame]'))");
        }
        assert.equal(await sliderValue(),startSize);
        await e(`${get(input)}.focus()`);
        assert.equal(await e(`document.activeElement===${get(input)} && ${get(input)}.matches(':focus-visible')`),true);
        const r=await point();
        const x=r[0]+r[2]*.67,y=r[1];
        const used=await counts(),saves=saveCount;
        await atPlay();
        const beforeTime=await progress();
        const dragAt=await epoch();
        await event('mousePressed',x,y);
        const dragTimes=[];
        let size=startSize,steps=0;
        for (let i=1;i<=12;i++) {
          // Serial paint acknowledgements on software GL must not run into the 8 s clip end.
          if (i>1 && (await progress())-beforeTime>4.25) break;
          steps=i;
          const at=await epoch();
          await event('mouseMoved',x-4*i,y);
          const next=await sliderValue();
          if (next!==size && instrumented) {
            const actual=await e('fc22.events.pointermove') || at;
            dragTimes.push((await paint(next,actual)).now-actual);
          }
          size=next;
        }
        assert.ok(size<startSize, JSON.stringify({size,x,y,recent:await e('fc22.lastInputs.slice(-5)')}));
        assert.equal(saveCount,saves,'draft must not call project:update');
        assert.equal(out(),startSize);
        assert.equal(await e(`${button('撤销')}.disabled`),true,'draft must not add history');
        assert.ok(await progress()>beforeTime,'draft did not stop video');
        const priorPaint=instrumented ? await since(size,dragAt) : null;
        const released=await epoch();
        await event('mouseReleased',x-4*steps,y);
        await watch(`${get(input)}.closest('.editable-number').dataset.draft==='false'`);
        assert.equal(await sliderValue(),size);
        assert.equal(saveCount,saves+1);
        assert.equal(await e("document.querySelector('video').paused"),false);
        const undoAt=await epoch();
        await key('z',{modifiers:2});
        await watch(`+${get(input)}.value===${startSize}`);
        if(instrumented){const u=await paint(startSize,undoAt);timings.undoMs=round(u.now-undoAt);}
        assert.equal(saveCount,saves+2);
        assert.equal(await e(`${button('撤销')}.disabled`),true);
        assert.equal(await e("document.querySelector('video').paused"),false);
        const stage=delta(await counts(),used);
        assert.deepEqual(Object.values(stage),[0,0,0,0,0,0,0],'drag/commit/undo rebuilt playback resources');
        captures.drag={latencyMs:distribution(dragTimes),resourceBuilds:stage,updatesDuring:0,updatesCommit:1,updatesUndo:1,
          historiesDuring:0, historiesCommit:1, commitPaintAlreadyVisible:priorPaint!==null&&priorPaint<=released};
        await pause();await seek(mid);
        const initial=await canvasHash();

        // Real pointer input; cancel via each platform event, then send the original pointerup.
        const cancels={};
        for(const kind of ['Escape','blur','pointercancel','lostpointercapture']){
          const c0=saveCount,c1=await counts();
          const [left,yFine,width]=await point();
          const xFine=left+width*.62, endFine=xFine-width*.15;
          await event('mousePressed',xFine,yFine,8);
          const v0=await epoch();
          await event('mouseMoved',xFine-width*.08,yFine,8);
          await event('mouseMoved',endFine,yFine,8);
          await watch(`+${get(input)}.value!==${startSize}`,2500);
          const fine=await sliderValue();
          assert.ok(fine<startSize&&fine>startSize-.14, JSON.stringify({kind,fine,expected:startSize,width}));
          if(instrumented)await paint(fine,v0);
          // A test build has a draw marker; the ordinary build waits on actual pixels.
          await watch(`${canvasHashCode}!==${initial}`);
          const t=await epoch();
          if(kind==='Escape')await key('Escape');
          else if(kind==='blur')await e("window.dispatchEvent(new Event('blur'))");
          else if(kind==='pointercancel')await e(`${get(rail)}.dispatchEvent(new PointerEvent('pointercancel',
            {bubbles:true,pointerId:fc22.pointer}))`);
          else {
            await e(`${get(rail)}.releasePointerCapture(fc22.pointer)`);
            await event('mouseMoved',endFine-1,yFine,8);
          }
          await watch(`+${get(input)}.value===${startSize}`);
          if(instrumented){const m=await paint(startSize,t);cancels[kind]=round(m.now-t);}
          await event('mouseReleased',endFine,yFine,8);
          assert.equal(saveCount,c0);
          await watch(`${canvasHashCode}===${initial}`);
          assert.deepEqual(Object.values(delta(await counts(),c1)),[0,0,0,0,0,0,0]);
        }
        timings.cancelMs=cancels;
        await event('mousePressed',x,y);await event('mouseReleased',x,y);
        assert.equal(saveCount,saves+2,'a no-change click must not add a save');
        const dbl=()=>e(`${get(input)}.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
        const exact= '.editable-number__exact input';
        const precise=async (value)=>{
          await watch(`Boolean(${get(exact)})`);
          await e(`(()=>{const el=${get(exact)};el.value=${JSON.stringify(String(value))};el.focus();})()`);
          await key('Enter');
        };
        await dbl();await precise(5);
        await watch("Boolean(document.querySelector('.editable-number__error'))");
        await key('Escape');
        assert.equal(out(),startSize);
        await dbl();await precise(3.75);
        await watch(`+${get(input)}.value===3.75`);
        await e(`${get(input)}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`);
        await watch(`+${get(input)}.value===1.5`);
        await key('z',{modifiers:2});
        await watch(`+${get(input)}.value===3.75`);
        await key('z',{modifiers:10});
        await watch(`+${get(input)}.value===1.5`);
        await key('z',{modifiers:2});
        await watch(`+${get(input)}.value===3.75`);
        await key('ArrowRight',{modifiers:8});
        await watch(`+${get(input)}.value===3.76 && ${button('重做')}.disabled`);
        failSave=true;
        await dbl();await precise(3.625);
        await watch("document.body.textContent.includes('合成写入失败')");
        await click('重试保存');
        let paddingAccepted = false;
        if (probeRetry) {
          // Reproduce a slow retry. A locked field is fine. An accepted edit must round-trip.
          await watch(`${get(input)}.disabled`);
          paddingAccepted = await e(`(() => {
            const section = [...document.querySelectorAll('details')]
              .find(d => d.firstElementChild.textContent === '画面风格与镜头细节');
            section.open = true;
            const field = [...section.querySelectorAll('label')]
              .find(l => l.textContent.trim() === '留白 (%)').querySelector('input');
            if (field.matches(':disabled') || field.readOnly || field.closest('[inert]')) return false;
            field.focus();
            if (document.activeElement !== field) throw Error('Padding field could not be focused');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '19');
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.blur();
            return field.value === '19';
          })()`);
        }
        {const timeout=Date.now()+5000;while(out()!==3.625&&Date.now()<timeout)await sleep(30);}
        assert.equal(out(),3.625);
        assert.equal(savedSizes.at(-1),3.625);
        const shortEdge = () => e("Math.min(document.querySelector('.project-preview__stage canvas').width,document.querySelector('.project-preview__stage canvas').height)");
        const reopen = async () => {
          await click('返回首页');
          await watch(`Boolean(${button('打开工程')})`);
          await click('打开工程');
          await watch(`Boolean(${get(input)})`);
          await studioTool('指针');
          await seek(mid);
          assert.equal(await sliderValue(),3.625,'old schema >2.8 must round-trip unchanged');
        };
        await seek(mid);
        let retained=await canvasHash(), retainedEdge=await shortEdge();
        await reopen();
        if(await shortEdge()!==retainedEdge) {
          // Downgrade was active on the previous live session; compare two full-res readings.
          retained=await canvasHash();retainedEdge=await shortEdge();await reopen();
        }
        if (probeRetry) {
          assert.equal(paddingAccepted, false, 'Save retry must lock the whole workbench, not just the size slider');
          const saved = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
          assert.equal(saved.style.frame.padding, .08, 'Attempt to edit while locked must not alter the model');
        }
        assert.equal(await canvasHash(),retained);
        captures.reopen={size:3.625,shortEdge:retainedEdge,sameFramePixels:true};
        assert.equal(await e(`${button('撤销')}.disabled`),true,'history clears on close');
        if (probeRetry) {
          assert.equal(await e("document.querySelector('.project-preview__interaction').inert"),false);
          await studioTool('画面');
          const newlyEdited = await e(`(() => {
            const section = [...document.querySelectorAll('details')]
              .find(d => d.firstElementChild.textContent === '画面风格与镜头细节');
            section.open = true;
            const field = [...section.querySelectorAll('label')]
              .find(l => l.textContent.trim() === '留白 (%)').querySelector('input');
            if (field.matches(':disabled') || field.closest('[inert]')) return false;
            field.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '19');
            field.dispatchEvent(new Event('input', {bubbles:true}));
            field.blur();
            return true;
          })()`);
          assert.ok(newlyEdited,'editing resumed after retry');
          await reopen();
          assert.equal(JSON.parse(readFileSync(join(dir,'project.json'),'utf8')).style.frame.padding,.19);
          captures.saveRetry={delayMs:1800,inert:true,paddingDuringLock:.08,paddingAfterUnlock:.19};
        }
        if (process.env.FOCUSCAST_POINTER_REPORTS) {
          // Store only synthesized video and application chrome; no capture APIs are invoked.
          await e('document.querySelector(".project-preview").scrollTop=0');
          await writeFile(join(dir,'editor.png'),(await wc.capturePage()).toPNG());
          const [bx,by,bw]=await point();
          await event('mousePressed',bx+bw*.6,by);await event('mouseMoved',bx+bw*.49,by);
          await sleep(140);
          await writeFile(join(dir,'size.png'),(await wc.capturePage()).toPNG());
          await key('Escape');await event('mouseReleased',bx+bw*.49,by);
        }
        if(shouldExport){
          if (faults) {
            // Force the real atomic write to fail. Do not mock project:update or project:flush.
            const fs = require('node:fs/promises');
            const tmp = join(dir, 'project.json.tmp');
            const waitDisk = async (expected) => {
              const limit = Date.now() + 6000;
              while (out() !== expected && Date.now() < limit) await sleep(40);
              assert.equal(out(), expected, 'The confirmed size must be written to disk');
            };
            await fs.mkdir(tmp);
            diskBlocked = true;
            try {
              await e(`${get(input)}.focus()`);
              await key('ArrowRight');
              await watch(`+${get(input)}.value===3.725`);
              await sleep(2900); // Longer than the 2 s autosave debounce.
              assert.equal(out(), 3.625);
              await e("document.querySelector('.export-panel').open=true");
              await watch(`Boolean(${button('重试保存')})`);
              await click('保存导出…');
              await watch(`!${button('返回首页')}.disabled`);
              await e(`(()=>{ const field=document.querySelector('[aria-label="导出格式"]');
                Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,'gif');
                field.dispatchEvent(new Event('change',{bubbles:true})); })()`);
              await click('保存导出…');
              await watch(`!${button('返回首页')}.disabled`);
              await e(`(()=>{ const field=document.querySelector('[aria-label="导出格式"]');
                Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,'mp4');
                field.dispatchEvent(new Event('change',{bubbles:true})); })()`);
              await click('返回首页');
              await watch("document.body.textContent.includes('未关闭工程')");
              await click('重试保存');
              await watch(`!${button('重试保存')}.disabled`);
              assert.equal(await e("document.querySelector('.project-preview__interaction').inert"),false);
              const retry = await e(`Boolean(${button('重试保存')})`);
              assert.deepEqual({ dialogsWhileBlocked, retry }, { dialogsWhileBlocked: 0, retry: true },
                'Failed disk writes must offer retry and prevent the export dialog');
            } finally {
              diskBlocked = false;
              await fs.rmdir(tmp);
            }
            await click('重试保存');
            await waitDisk(3.725);
            await e(`${get(input)}.focus()`);
            await key('z',{modifiers:2});
            await watch(`+${get(input)}.value===3.625`);
            await waitDisk(3.625);
            captures.diskFailure={dialogsWhileBlocked,shortReplay:true,closeStayedOpen:true,mp4:true,gif:true};
          }
          await seek(trim);
          await click('修剪开头');
          await watch("Boolean(document.querySelector('.timeline__cut'))");
          await seek(cuts,trim+cuts);
          await click('修剪结尾');
          await watch(`Math.abs(+${get(seeking)}.max-${cuts})<.005`);
          const phases={};
          for(format of ['mp4','gif']){
            const fps=format==='mp4'?30:15;
            const hashes={};
            for(const i of frames){await seek(i/fps,trim+i/fps);hashes[i]=await canvasHash();}
            await e("document.querySelector('.export-panel').open=true");
            if(format==='gif'){
              await e(`(()=>{const field=document.querySelector('[aria-label="导出格式"]');
                Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,'gif');
                field.dispatchEvent(new Event('change',{bubbles:true}));})()`);
              await e(`(()=>{const field=document.querySelector('.export-panel input[type=number]');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'1920');
                field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            }
            // Hide the menu during the body gesture: the top-level command can be
            // invoked independently without a pointer hitting the popup's covered area.
            if (await exportDefault()) await e("document.querySelector('.export-panel').open=false");
            const [bx,by,bw]=await point();
            await event('mousePressed',bx+bw*.55,by);await event('mouseMoved',bx+bw*.44,by);
            const beforeSave=saveCount;
            await e("document.querySelector('.export-panel').open=true");
            await click('保存导出…');
            await event('mouseReleased',bx+bw*.44,by);
            const dialogDeadline = Date.now() + 10000;
            while (!exportedNames[format] && Date.now() < dialogDeadline) await sleep(20);
            assert.ok(exportedNames[format], 'No output file name received for ' + format);
            await watch(`document.querySelector('.export-panel').innerText.includes(${JSON.stringify('已导出 '+exportedNames[format])})`,45000);
            assert.equal(saveCount,beforeSave,'export must discard unconfirmed size');
            assert.equal(await sliderValue(),3.625);
            assert.deepEqual(rgba[format],hashes,'exact RGBA hashes for confirmed cursor at three '+format.toUpperCase()+' frames');
            phases[format]={capturedFrames:Object.keys(rgba[format]).length,previewFrameHashMatch:true};
          }
          // Output cleanup is checked on the existing preview export smoke as well.
          cancelledName=true;format='mp4';
          await e(`(()=>{const field=document.querySelector('[aria-label="导出格式"]');
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,'mp4');
            field.dispatchEvent(new Event('change',{bubbles:true}));})()`);
          await click('保存导出…');
          await watch(`Boolean(${button('取消导出')})`);
          await click('取消导出');
          await watch("document.querySelector('.export-panel').innerText.includes('已取消导出')");
          assert.ok(!(await readdir(dir)).some(x=>x==='Cancelled.mp4'||x.startsWith('.focuscast-export-')));
          captures.export={...phases,files:exportedNames,sizeOnDisk:out(),cancelledCleanly:true};
        }
        if(instrumented && !shouldExport){
          // Isolated sustained slow-draw injection, not included in latency/FPS comparisons.
          await seek(process.env.FOCUSCAST_POINTER_CASE==='long'?300.24:0);
          await e('window.fc22Slow=true');
          const qualityStart=await epoch();
          await atPlay();
          const reduced=await watch(`fc22.draws.find(d=>d.now>=${qualityStart} && d.shortEdge<1080 && d.drawn!==null)`,7000);
          captures.quality={shortEdge:reduced.shortEdge,pointerStillDrawn:reduced.drawn!==null};
          await e('window.fc22Slow=false');await pause();
        }
      }
      assert.equal(watching,true);
      assert.equal(outbound,0);
      assert.deepEqual(errors,[]);
      const gpu=(await app.getGPUInfo('basic')).auxAttributes?.glRenderer;
      const report={electron:process.versions.electron,chromium:process.versions.chrome,gpu:typeof gpu==='string'?gpu:null,
        ...info,mode:baseline?'number box (baseline)':'real slider',instrumented,
        entryMs,firstMs,idle,playing,timings,...captures};
      await writeFile(join(dir,'pointer-report.json'),JSON.stringify(report,null,2));
      console.log('POINTER_E2E_PASS', JSON.stringify(report));
      process.exit(0);
    } catch(error){console.error('POINTER_E2E_FAIL',error,errors);process.exit(1);}
  });
});
require(resolve('out/main/index.js'));
