/* Electron app, real UI and cached WebGL/FFmpeg, throwaway synthetic projects only. */
const { app, desktopCapturer, dialog, ipcMain, session } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');

const temp = process.env.FOCUSCAST_STUDIO_WORK;
if (!temp || process.env.FOCUSCAST_INPUT_PROBE || process.env.FOCUSCAST_AV_PROBE)
  throw Error('Synthetic Cursor Studio test only; real capture/input probes must be off.');
const cfg = JSON.parse(readFileSync(join(temp, 'studio-fixture.json'), 'utf8'));
let active = cfg.first, format = 'mp4', updates = 0, outbound = 0;
const draws = { mp4: {}, gif: {} };
const revisions = new Map();
const inspect = p => JSON.parse(readFileSync(join(p, 'project.json'), 'utf8'));
const leaf = (path) => join(temp, path);
app.setPath('userData', leaf('userdata'));
app.getAppPath = () => temp;
desktopCapturer.getSources = async () => [];
dialog.showOpenDialog = async (_win, opts) => ({
  canceled: false, filePaths: [opts?.filters?.some((f) => f.extensions.includes('json')) ? leaf('studio-preset.json') : active],
});
dialog.showSaveDialog = async (_win, opts) => ({
  canceled: false, filePath: leaf(opts?.defaultPath?.endsWith('.json') ? 'studio-preset.json' : 'studio.' + format),
});
const hash = bytes => {
  let h = 2166136261;
  for (const v of bytes) h = Math.imul(h ^ v, 16777619);
  return h;
};
const native = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, callback) => native(channel, (evt, ...args) => {
  if (channel === 'project:update') { updates++; revisions.set(args[0], args[1]); }
  if (channel === 'export:workerFrame') {
    const n = args[0];
    const sample = cfg.frames[format].findIndex((f) => f[0] === n);
    if (sample !== -1 && !(n in draws[format])) {
      const bytes = Buffer.from(args[1]);
      draws[format][n] = hash(bytes);
      if (sample === 1) writeFileSync(leaf(format + '-uncoded.rgba'), bytes);
    }
  }
  return callback(evt, ...args);
});
void app.whenReady().then(() => {
  const requests = session.defaultSession.webRequest;
  const original = requests.onBeforeRequest.bind(requests);
  requests.onBeforeRequest = (listener) => original((details, callback) => {
    const u = new URL(details.url);
    if (/^(?:https?|wss?|ftp):$/.test(u.protocol) || u.protocol === 'file:' && u.host) outbound++;
    listener(details, callback);
  });
});

function installReadback() {
  const g = window, p = WebGL2RenderingContext.prototype;
  const count = { stageContext: 0, trialContext: 0, stageTextures: 0, trialTextures: 0, stageAudio: 0 };
  const kind = (c) => c.classList?.contains('cursor-studio__pad') ? 'trial' : c.getAttribute?.('aria-label') === '合成预览画面' ? 'stage' : 'other';
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(t, options) {
    if (t !== 'webgl2' || !options) return getContext.call(this, t, options);
    const type = kind(this);
    if (type !== 'other') count[type + 'Context']++;
    return getContext.call(this, t, { ...options, preserveDrawingBuffer: true });
  };
  const texture = p.createTexture;
  p.createTexture = function(...a) {
    const type = kind(this.canvas);
    if (type !== 'other') count[type + 'Textures']++;
    return texture.apply(this, a);
  };
  const Audio = g.Audio;
  g.Audio = new Proxy(Audio, { construct(t, a) { count.stageAudio++; return Reflect.construct(t, a); } });
  const program = new WeakMap();
  const current = new WeakMap();
  const location = new WeakMap();
  const where = p.getUniformLocation;
  p.getUniformLocation = function(prog, name) {
    const q = where.call(this, prog, name);
    if (q) {
      location.set(q, [prog, name]);
      if (name === 'u_cursorSize') program.set(prog, {});
    }
    return q;
  };
  const use = p.useProgram;
  p.useProgram = function(u) { current.set(this, u); return use.call(this, u); };
  const fields = ['u_cursorSize', 'u_center', 'u_hotspot', 'u_rotation', 'u_kind', 'u_fill'];
  for (const method of ['uniform1fv', 'uniform2fv', 'uniform4fv', 'uniform1iv']) {
    const original = p[method];
    p[method] = function(loc, v, ...rest) {
      const info = location.get(loc), record = info && program.get(info[0]);
      if (record && fields.includes(info[1])) record[info[1]] = Array.from(v);
      return original.call(this, loc, v, ...rest);
    };
  }
  const ptr = [], measure = [], input = [];
  const d = p.drawArrays;
  p.drawArrays = function(...args) {
    const val = d.apply(this, args);
    const record = program.get(current.get(this));
    const type = kind(this.canvas);
    if (type !== 'other' && record?.u_kind?.[0] === 3) {
      ptr.push({ ...record, type, at: performance.now(),
        mediaTime: type==='stage' ? document.querySelector('.project-preview__decoder')?.currentTime : undefined });
      if (ptr.length > 2000) ptr.shift();
    }
    return val;
  };
  document.addEventListener('pointermove', (e) => {
    if (e.buttons & 1) {
      measure.push({ at: e.timeStamp, x: e.clientX });
      if (measure.length > 256) measure.shift();
    }
  }, { capture: true });
  for (const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','blur']) {
    document.addEventListener(type,(e)=> {
      input.push({ type, t:e.timeStamp, x:e.clientX,y:e.clientY, bs:e.buttons, p:e.pointerId,
        target:e.target?.tagName,cls:e.target?.className });
      if(input.length>40)input.shift();
    },true);
  }
  g.studio25 = { count, ptr, measure, input };
}

const sleep = ms => new Promise((ok) => setTimeout(ok, ms));
const json = JSON.stringify;
const byText = (text, sel = 'button') => `[...document.querySelectorAll(${json(sel)})].find(x => x.textContent.trim().replace(/…$/, '') === ${json(text.replace(/…$/, ''))})`;
const get = s => `document.querySelector(${json(s)})`;
const studio = '.cursor-studio', pad = studio + ' canvas', main = '[aria-label="合成预览画面"]';
const playback = '.project-preview__decoder', seekBar = '.project-preview__seek input';
const quantiles = a => {
  const x = a.filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  const q = p => Number(x[Math.ceil(p * x.length) - 1]?.toFixed(2));
  return x.length ? { n: x.length, p50: q(.5), p95: q(.95), max: q(1) } : { n: 0 };
};
let first = true;
app.on('browser-window-created', (_evt, win) => {
  if (!first) return;
  first = false;
  const wc = win.webContents;
  const errors = [];
  wc.setBackgroundThrottling(false);
  wc.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  wc.once('did-finish-load', async () => {
    const e = js => wc.executeJavaScript(js, true);
    const matches = (expr, wait = 12_000) => waitFor(async () => await e(expr), expr, wait);
    async function waitFor(check, label, wait = 10_000) {
      const end = Date.now() + wait;
      while (Date.now() < end) {
        const x = await check();
        if (x) return x;
        await sleep(32);
      }
      throw Error('Timed out: ' + label + ' | ' + await e(`document.body.innerText.slice(-360) + JSON.stringify({
        input:studio25.input.slice(-7), ptr:studio25.ptr.slice(-2),
        trial:document.querySelector('.cursor-studio__pad')?.getBoundingClientRect().toJSON(),
        draft:[...document.querySelectorAll('.cursor-studio input[type=range]')].map(a=>a.value)})`));
    }
    const click = async (label, selector = 'button') => {
      const node = byText(label, selector);
      await matches(`Boolean(${node})`);
      await e(`(${node}).click()`);
    };
    function valueCode(selector, val, event = 'input') {
      const proto = event === 'change' ? 'HTMLSelectElement' : 'HTMLInputElement';
      return `(()=>{const n=${get(selector)};n.focus({preventScroll:true});
        Object.getOwnPropertyDescriptor(${proto}.prototype,'value').set.call(n,${json(String(val))});
        n.dispatchEvent(new Event(${json(event)},{bubbles:true})); })()`;
    }
    const change = (selector, val, event) => e(valueCode(selector, val, event));
    const ledger = () => e('({...studio25.count})');
    const cdp = (method, data) => wc.debugger.sendCommand(method, data);
    async function key(key, modifiers = 0) {
      const codes = { z: 'KeyZ', y: 'KeyY', Escape: 'Escape', Enter: 'Enter', ArrowRight: 'ArrowRight', ' ': 'Space' };
      const vk = { z: 90, y: 89, Escape: 27, Enter: 13, ArrowRight: 39, ' ': 32 };
      const opts = { key, code: codes[key] ?? key, windowsVirtualKeyCode: vk[key], modifiers };
      await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...opts });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...opts });
    }
    const mouse = (type, x, y, b = 0, modifiers = 0, clicks = 1) => cdp('Input.dispatchMouseEvent', { type, x, y,
      button: type === 'mouseMoved' && !b ? 'none' : 'left', force: b ? .5 : 0, buttons: b, modifiers, clickCount: clicks });
    const field = (id) => `${studio} [data-field="${id}"]`;
    const assertUpdates = async (before, n) => {
      if (n) await waitFor(() => updates >= before+n, 'commit count');
      else await sleep(100);
      assert.equal(updates - before, n);
    };
    const lastPointer = canvas => e(`studio25.ptr.findLast(f=>f.type===${json(canvas)})`);
    const snapCode = `(()=>{const c=${get(main)},gl=c.getContext('webgl2');
      const rgba=new Uint8Array(c.width*c.height*4);gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      let h=2166136261, maskX=0,maskY=0, n=0;
      for(let y=c.height-1;y>=0;y--)for(let x=0;x<c.width;x++){
        const i=4*(y*c.width+x);
        for(let k=0;k<4;k++)h=Math.imul(h^rgba[i+k],16777619);
        if(rgba[i]>227 && rgba[i+1]<26 && rgba[i+2]>44 && rgba[i+2]<104){maskX+=x+.5;maskY+=c.height-y-.5;n++;}
      }
      return { h,n,x:maskX/n,y:maskY/n,pixels:[c.width,c.height] };})()`;
    const seek = async (out, source) => {
      await change(seekBar, out);
      await matches(`Math.abs(Number(${get(main)}?.dataset.sourceTime)-${source})<.002 && !${get(playback)}?.seeking`);
    };
    async function openStudio() {
      const visible = `Boolean(${get(studio)}?.getClientRects().length)`;
      if (await e(visible)) return;
      const possible = `document.querySelector('button[data-tool="cursor"],button[aria-label="指针"],button[title="指针"]')
        ?? (${byText('指针','.studio-rail button')}) ?? (${byText('指针')})`;
      if (await e(`Boolean(${possible})`)) await e(`(${possible}).click()`);
      if (!await e(visible)) {
        const legacy = byText('画面风格与镜头细节','summary');
        await matches(`Boolean(${legacy})`);
        await e(`(${legacy}).parentElement.open=true`);
      }
      await matches(visible);
      await e(`${get(studio)}.scrollIntoView({block:'nearest'})`);
      await matches(`Boolean(${get(pad)}.dataset.trialFrame)`);
    }
    async function open() {
      const before = await ledger();
      await click('打开工程');
      await matches(`${get(main)}?.dataset.sourceTime!==undefined`);
      if (!await e(`Boolean(${get(pad)}?.getClientRects().length)`))
        assert.equal((await ledger()).trialContext, before.trialContext, 'hidden Cursor Studio must not allocate a second context');
      await openStudio();
    }
    async function reopen(p = active) {
      active = p;
      await click('返回首页'); await open();
    }
    async function exact(id, val) {
      const node = field(id);
      const slider = get(node + ' input[type=range]');
      await e(`(()=>{const a=${slider};a.scrollIntoView({block:'nearest'});a.focus({preventScroll:true});})()`);
      await key('Enter');
      const exact = node + ' .editable-number__exact input';
      await matches(`Boolean(${get(exact)})`);
      await change(exact, val);
      await key('Enter');
      await matches(`Number(${slider}.value)===${val}`);
    }
    const colorInput = async (label) => e(`'#'+CSS.escape((${byText(label, studio + ' .cursor-studio__color label')}).htmlFor)`);
    async function enterColor(label, color) {
      const selectorInput = await colorInput(label);
      await change(selectorInput, color);
      await key('Enter');
      await matches(`${get(selectorInput)}.value===${json(color)}`);
    }
    async function screenshot(name, alreadyCentered = false) {
      if (!process.env.FOCUSCAST_CURSOR_STUDIO_REPORTS) return;
      if (!alreadyCentered) await e(`(()=>{const s=${get(studio)};
        const title=s.querySelector('header');title.scrollIntoView({block:'start'});
        let scroll=s.parentElement;
        while(scroll && (!['auto','scroll'].includes(getComputedStyle(scroll).overflowY) || scroll.scrollHeight<=scroll.clientHeight))
          scroll=scroll.parentElement;
        const y=title.getBoundingClientRect().top;
        const top=(document.querySelector('.project-preview__top')?.getBoundingClientRect().bottom ?? 0)+8;
        if(y<top)(scroll ?? window).scrollBy({ top:y-top, behavior:'instant' });
      })()`);
      const rect = await e(`(()=>{const b=${get(studio)}.getBoundingClientRect(),
        top=document.querySelector('.project-preview__top')?.getBoundingClientRect().bottom ?? 0;
        const x=Math.max(0,Math.floor(b.x)-4),y=Math.max(Math.ceil(top),Math.floor(b.y)-4,0);
        return {x,y,width:Math.max(1,Math.min(innerWidth-x,Math.ceil(b.width)+8)),
          height:Math.max(1,Math.min(innerHeight-y,Math.floor(b.bottom-y)+4))};})()`);
      assert.ok(rect.width>=150 && rect.height>=175);
      writeFileSync(leaf(name),(await wc.capturePage(rect)).toPNG());
    }
    async function motionLoop() {
      await e(`${get(pad)}.scrollIntoView({block:'center'})`);
      await click('循环样片', studio + ' button');
      const saw = new Set();
      const end = Date.now() + 4900;
      while (Date.now() < end) {
        saw.add(await e(`${get(pad)}.dataset.trialPhase`)); await sleep(45);
      }
      assert.deepEqual(['移动','急停','按压','拖动','滚轮'].filter(k => !saw.has(k)), []);
      await click('停止循环', studio + ' button');
      return [...saw];
    }
    const slideXY = async id => {
      const rail = get(field(id) + ' .editable-number__rail');
      await e(`${rail}.scrollIntoView({block:'center'})`);
      return e(`(()=>{const rail=${rail}, b=rail.getBoundingClientRect(), x=b.left+b.width*.52,y=b.top+b.height/2;
        if(document.elementFromPoint(x,y)!==rail)throw Error('Unreachable control '+document.elementFromPoint(x,y)?.outerHTML.slice(0,100));
        return {x,y,w:b.width};})()`);
    };
    try {
      win.setContentSize(1440,900);
      await e(`(${installReadback.toString()})()`);
      wc.debugger.attach('1.3');
      await open();
      const old = inspect(active).style.cursor;
      assert.equal(old.style,'macos'); assert.equal(old.size,3.437);
      const liveMain = await e(`${get(studio)}.dataset.liveLook === 'true'`);
      await seek(cfg.checks[0].output,.5);
      const phases = await motionLoop();
      const sizeStart = Number(await e(`${get(field('size') + ' input[type=range]')}.value`));
      const mouseBounds = await slideXY('size');
      const { x, y, w } = mouseBounds;
      const assets0 = await ledger();
      const update0 = updates;
      const trialStart = await lastPointer('trial'), stageStart = await lastPointer('stage');
      if (liveMain) {
        await click('播放');
        await matches(`!${get(playback)}.paused`);
      }
      const gestureStart = await e('performance.now()');
      await mouse('mousePressed', x, y, 1);
      const samples = [];
      for (const u of [.025,.049,.076,.108,.141,.168,.203,.239,.267,.295,.329,.361]) {
        const before = (await lastPointer('trial')).u_cursorSize[0];
        const epoch = await e('performance.now()');
        await mouse('mouseMoved',x - u*w,y,1);
        const at = await matches(`studio25.ptr.findLast(f=>f.type === 'trial' && f.at >= ${epoch}
          && f.u_cursorSize[0]!==${before})?.at`, 5000);
        const input = await e(`studio25.measure.findLast(f=>f.at >= ${epoch})?.at`);
        if (input !== undefined) samples.push(at - input);
      }
      assert.equal(updates, update0, 'a drag is not a project revision');
      const draft = Number(await e(`${get(field('size') + ' input[type=range]')}.value`));
      assert.ok(draft < sizeStart);
      assert.notEqual((await lastPointer('trial')).u_cursorSize[0], trialStart.u_cursorSize[0]);
      const stagePlayback = liveMain ? await e(`(()=>{
        const ptr=studio25.ptr.filter(f=>f.type==='stage'&&f.at>=${gestureStart});
        const v=${get(playback)};
        return { pointerDrawCalls:ptr.length, distinctMediaClockSamples:new Set(ptr.map(f=>f.mediaTime)).size,
          actualMediaClockStart:ptr[0]?.mediaTime, actualMediaClockEnd:ptr.at(-1)?.mediaTime, pausedAtRelease:v.paused };
      })()`) : undefined;
      const mainMoves = (await lastPointer('stage')).at > stageStart.at;
      if (liveMain) assert.ok(mainMoves, 'the production video kept drawing while entering the gesture');
      await mouse('mouseReleased',x-.361*w,y);
      await assertUpdates(update0,1);
      const confirmAssets = await ledger();
      if (liveMain) assert.deepEqual(confirmAssets, assets0, 'paint-only drag/confirm rebuilds no GL context, texture or audio');
      if (await e(`Boolean(${byText('暂停')})`)) await click('暂停');
      await click('撤销');
      await matches(`Number(${get(field('size') + ' input[type=range]')}.value)===${sizeStart}`);
      await assertUpdates(update0,2);
      await click('重做');
      await matches(`Number(${get(field('size') + ' input[type=range]')}.value)===${draft}`);
      await assertUpdates(update0,3);
      const cancelled = updates;
      const p2 = await slideXY('size');
      await mouse('mousePressed',p2.x,p2.y,1,8);
      await mouse('mouseMoved',p2.x+p2.w*.18,p2.y,1,8);
      await matches(`Number(${get(field('size') + ' input[type=range]')}.value)!==${draft}`);
      await key('Escape');
      await mouse('mouseReleased',p2.x+p2.w*.18,p2.y,0,8);
      await matches(`Number(${get(field('size') + ' input[type=range]')}.value)===${draft}`);
      await assertUpdates(cancelled,0);
      await exact('size',2.4);
      for (const [label, id] of [['落针','dart'],['经典箭头','system'],['取景环','ring'],['圆点','dot']]) {
        const before = updates;
        await click(label, studio+' .cursor-studio__skins button');
        await matches(`(${byText(label, studio+' .cursor-studio__skins button')}).getAttribute('aria-pressed')==='true'`);
        await assertUpdates(before,1);
        assert.equal([...revisions.values()].at(-1).style.cursor.style,id);
      }
      await click('颜色、热点与旧版皮肤',studio+' summary');
      await exact('hot-x',2.75); await exact('hot-y',-1.75); await exact('shadow',37);
      await enterColor('填充色','#FF0044'); await enterColor('描边色','#0F0F10');
      await click('移动与点击反馈',studio+' summary');
      await exact('press',23);
      await seek(cfg.checks[0].output,.5);
      const measured = [];
      let pRaster;
      for (const check of cfg.checks) {
        await seek(check.output, check.source);
        const raster = await e(snapCode), pointer = await lastPointer('stage');
        const h = check.expectedHotspot;
        const [cos,sin] = pointer.u_rotation, ratio = pointer.u_cursorSize[0]/48;
        const observed = { x: raster.x + ratio*(cos*h.x - sin*h.y),
          y: raster.y + ratio*(sin*h.x + cos*h.y) };
        const anchored = Math.hypot((observed.x-check.position.x)/check.scale.x, (observed.y-check.position.y)/check.scale.y);
        assert.ok(raster.n > 20, 'actual pointer was rasterized into the recording');
        assert.ok(anchored <= 1, 'raster hotspot error: '+anchored);
        assert.ok(Math.hypot(pointer.u_center[0]-check.position.x,pointer.u_center[1]-check.position.y)<.001);
        assert.equal(pointer.u_hotspot[0],Math.fround((12+2.75)/48));
        assert.equal(pointer.u_hotspot[1],Math.fround((12-1.75)/48));
        measured.push({ sourceTime:check.source, sourcePixelError: +anchored.toFixed(4), visibleFillPixels:raster.n });
        pRaster ??= raster;
      }
      for (const hidden of cfg.hidden) {
        await seek(hidden.output,hidden.source);
        assert.equal((await e(snapCode)).n,0,'cropped-away and outside-capture pointer is not painted');
      }
      await seek(cfg.checks[0].output,.5);
      let stageDraftColor = false;
      if (liveMain) {
        const prior = updates, assets = await ledger(), before = (await e(snapCode)).h;
        const input = await colorInput('填充色');
        await change(input,'#11CC55');
        await matches(`Math.abs(studio25.ptr.findLast(f=>f.type==='stage')?.u_fill[1]-.8)<.001`);
        assert.notEqual((await e(snapCode)).h,before,'the paused formal frame renders the color draft');
        await key('Escape');
        await matches(`Math.abs(studio25.ptr.findLast(f=>f.type==='stage')?.u_fill[1])<.001`);
        assert.equal((await e(snapCode)).h,before);
        await assertUpdates(prior,0);
        assert.deepEqual(await ledger(),assets);
        stageDraftColor = true;
      }
      await click('跨工程复用',studio+' summary');
      await change(studio+' .cursor-studio__preset input','合成 · 校准圆点');
      await click('保存当前样式',studio+' .cursor-studio__preset button');
      await matches(`${get(studio+' .cursor-studio__preset')}.innerText.includes('已保存完整样式')`);
      const committed = [...revisions.values()].at(-1).style.cursor;
      assert.equal(committed.size,2.4); assert.equal(committed.press,.23);
      await screenshot('cursor-paper.png');
      const panel = '.preset-panel';
      if (await e(`Boolean(${get('[aria-controls="studio-presets"]')})`))
        await e(`${get('[aria-controls="studio-presets"]')}.click()`);
      else await e(`${get(panel)}.open=true`);
      await matches(`Boolean(${get(panel)}?.getClientRects().length)`);
      const presetOption = panel + ' select';
      const loadedPreset = () => matches(`[...${get(presetOption)}.options]
        .find(o=>o.textContent==='合成 · 校准圆点')?.value`);
      const savedPreset = await loadedPreset();
      await change(presetOption,savedPreset,'change');
      await click('导出 JSON',panel+' button');
      const exportedPreset = await waitFor(() => {
        try { return JSON.parse(readFileSync(leaf('studio-preset.json'), 'utf8')); } catch { return false; }
      }, 'preset JSON');
      assert.deepEqual(exportedPreset.style.cursor,committed);
      await click('删除预设',panel+' button');
      await matches(`![...${get(presetOption)}.options].some(o=>o.value===${json(savedPreset)})`);
      await click('导入 JSON',panel+' button');
      assert.equal(await loadedPreset(),savedPreset);
      if (await e(`Boolean(${get('[aria-controls="studio-presets"]')})`))
        await e(`${get('[aria-controls="studio-presets"]')}.click()`);
      await reopen();
      await seek(cfg.checks[0].output,.5);
      assert.deepEqual(inspect(active).style.cursor,committed);
      assert.deepEqual(await e(snapCode),pRaster, 'reopen renders the identical paused frame');
      await e(`${get(pad)}.scrollIntoView({block:'center'})`);
      const [cx,cy] = await e(`(()=>{const b=${get(pad)}.getBoundingClientRect();return [b.left+b.width*.52,b.top+b.height*.45]})()`);
      const beforeTrial = updates;
      await e(`${get(studio+' [aria-label="试用区显示热点辅助线"]')}.click()`);
      await mouse('mouseMoved',cx,cy);
      await mouse('mousePressed',cx,cy,1);
      await mouse('mouseMoved',cx-8,cy+5,1);
      await matches(`${get(pad)}.dataset.trialPhase==='拖动'`);
      await matches(`!${get(studio+' .cursor-studio__guide')}.hidden`);
      await screenshot('cursor-live.png',true);
      await mouse('mouseReleased',cx-8,cy+5);
      await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:cx,y:cy,deltaX:0,deltaY:90});
      await matches(`${get(pad)}.dataset.trialPhase==='滚轮'`);
      await assertUpdates(beforeTrial,0);
      // Trial/guide interaction has no pixels in the real frame.
      assert.deepEqual(await e(snapCode),pRaster);

      const instant = {};
      for (format of ['mp4','gif']) {
        const reference = {};
        for (const [frame,out,source] of cfg.frames[format]) {
          await seek(out,source); reference[frame]=(await e(snapCode)).h;
        }
        const exp = '.export-panel';
        const showExport = get('.studio-header-export');
        if (await e(`Boolean(${showExport}) && !${get(exp)}?.open`)) await e(`${showExport}.click()`);
        else if (!await e(`Boolean(${get(exp)})`)) await click('导出');
        if (!await e(`Boolean(${showExport})`))
          await e(`(()=>{const d=${get(exp)};if(d?.tagName==='DETAILS')d.open=true;})()`);
        if(format==='gif') {
          await change('[aria-label="导出格式"]','gif','change');
          await matches(`${get(exp+' input[type=number]')}!==null`);
          await change(exp+' input[type=number]',1920);
        }
        await click('保存导出…');
        await matches(`document.body.innerText.includes('已导出 studio.'+${json(format)})`, 55_000);
        assert.deepEqual(draws[format],reference,'encoded input matches actual preview RGBA at matching scale and output time');
        instant[format] = Object.keys(reference).length;
      }

      win.setContentSize(960,600);
      await reopen(cfg.second);
      await seek(cfg.frames.gif[2][1],cfg.frames.gif[2][2]);
      const other = inspect(active);
      assert.equal(other.style.cursor.style,'windows');
      await click('跨工程复用',studio+' summary');
      const option = await matches(`[...${get(studio+' .cursor-studio__preset select')}.options]
        .find(x=>x.textContent==='合成 · 校准圆点')?.value`);
      await change(studio+' .cursor-studio__preset select',option,'change');
      const beforeApply = updates;
      await click('仅套用指针',studio+' .cursor-studio__preset button');
      await assertUpdates(beforeApply,1);
      const result = [...revisions.values()].at(-1);
      assert.deepEqual(result.style.cursor,committed);
      assert.deepEqual(result.style.background,other.style.background);
      assert.deepEqual(result.speedRanges,other.speedRanges);
      await click('浅底',studio+' button');
      await e(`${get(pad)}.scrollIntoView({block:'center'})`);
      await matches(`${get(studio+' .cursor-studio__trial')}.dataset.tone==='graphite'`);
      await screenshot('cursor-graphite.png');
      assert.equal(outbound,0);
      const meta = await e(`(()=>{
        const gl=${get(main)}.getContext('webgl2');
        const info=gl.getExtension('WEBGL_debug_renderer_info');
        return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio, gpu:info ?
          gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)};
      })()`);
      const report = { ...meta, electron:process.versions.electron,
        liveMain, stageDraftColor, stagePlayback, phases, mouseGesture: { start: sizeStart, draft, updates: 1, undo: true, redo: true, cancelled: true,
          trialInputToDrawArraysReturnMs: quantiles(samples), assets0, confirmAssets },
        rasterHotspotChecks:measured, clippedPointerCases:cfg.hidden.length, equalPixelsAfterReopen:true,
        exportFrameHashes:instant, crossProjectPreset:true, presetJsonRoundtrip:true, trialExcluded:true, outbound, rendererErrors:errors };
      assert.deepEqual(errors, []);
      writeFileSync(leaf('studio-report.json'),JSON.stringify(report,null,2));
      console.log('CURSOR_STUDIO_E2E_PASS',JSON.stringify(report));
      process.exit(0);
    } catch (err) { console.error('CURSOR_STUDIO_E2E_FAIL',err,errors); process.exit(1); }
  });
});
require(resolve('out/main/index.js'));

