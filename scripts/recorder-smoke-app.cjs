// Real built Electron application, with synthetic capture ports only. Never invokes real
// desktop capture, media streams, native hook, or native shortcut registration.
const assert = require('node:assert/strict');
const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain } = require('electron');
const root = process.env.FOCUSCAST_RECORDER_FIXTURE;
if (!root || process.env.FOCUSCAST_INPUT_PROBE || process.env.FOCUSCAST_AV_PROBE) throw Error('Use the recorder smoke runner with synthetic fixture only');
const screenshotRoot = process.env.FOCUSCAST_RECORDER_SCREENSHOTS;
const { createAdapter } = require(join(root, 'adapter.cjs'));
const entry = pathToFileURL(join(process.cwd(), 'out', 'renderer', 'index.html')).href;
const preload = join(process.cwd(), 'out', 'preload', 'index.js');
app.setPath('userData', join(root, 'userdata'));
app.setPath('videos', join(root, 'videos'));
desktopCapturer.getSources = async () => { throw Error('Native source capture is forbidden in the synthetic smoke'); };
const rawHandle = ipcMain.handle.bind(ipcMain);
const fixtureImage = (name, color, ink) => 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">' +
  '<rect width="640" height="360" fill="' + color + '"/><rect width="640" height="35" fill="' + ink + '" opacity=".24"/>' +
  '<rect x="25" y="58" width="148" height="277" fill="' + ink + '" opacity=".12"/>' +
  '<text x="195" y="123" fill="' + ink + '" font-size="29" font-family="sans-serif">' + name + '</text>' +
  '<path d="M200 198h330m-330 25h280m-280 25h312m-312 25h219" stroke="' + ink + '" opacity=".48" stroke-width="4"/></svg>',
);
const sources = [
  { id: 'screen:1:0', kind: 'monitor', name: '合成显示器', thumbnailDataUrl: fixtureImage('Synthetic desktop', '#58645d', '#f1efdb'),
    scaleFactor: 1.5, isPrimary: true, displayId: 1, boundsPhysical: { x: -640, y: 0, width: 640, height: 360 } },
  { id: 'window:111:0', kind: 'window', name: '发布检查 · 浅色网页', thumbnailDataUrl: fixtureImage('Release checklist', '#eeeee4', '#253930'),
    scaleFactor: 1, hwnd: '111' },
  { id: 'window:112:0', kind: 'window', name: 'camera.ts · 深色编辑器', thumbnailDataUrl: fixtureImage('Typed camera cues', '#20212a', '#eff1d9'),
    scaleFactor: 1, hwnd: '112' },
];
let adapter;
let openReal;
let recent = {};
const fullChain=process.env.FOCUSCAST_INTEGRATED_CHAIN === '1';
const overlayAudit=process.env.FC_AUDIT_OVERLAY === '1';
if(fullChain){
  app.getAppPath=()=>root;
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[adapter.metrics().folder]});
  dialog.showSaveDialog=async(_parent,options)=>({canceled:false,filePath:join(root,options.defaultPath)});
}
ipcMain.handle = (channel, handler) => {
  if (channel === 'app:getVersion') return rawHandle(channel, () => require('../package.json').version);
  if (channel === 'project:openPath') { openReal = handler; return rawHandle(channel, handler); }
  if (channel === 'capture:getCapabilities') return rawHandle(channel, () => ({
    ffmpegVersion: 'synthetic-fixture', ffmpegPath: 'synthetic-only', gfxcapture: true, ddagrab: true, uiohook: false,
  }));
  if (channel === 'capture:listSources') return rawHandle(channel, () => sources);
  if (channel === 'capture:pickRegion') return rawHandle(channel, () => null); // deterministic canceled region
  if (channel === 'av:openPrivacySettings') return rawHandle(channel, () => undefined); // never launch platform settings
  if (channel === 'recording:overlayDrag') return rawHandle(channel, (event, phase) => {
    if (!adapter.overlay.drag(event.sender.id,phase)) throw Error('Synthetic overlay sender refused');
  });
  if (channel.startsWith('recording:')) return rawHandle(channel, async (event, ...args) => {
    const definition = adapter.handlers[channel];
    const status = await definition.handle(event, ...definition.parseArgs(args));
    if (!status?.project) return status;
    if (recent.fixtureId !== status.project.projectId) {
      // Reopen the disk artifact through the real app store/protocol. No virtual video URL.
      recent = { fixtureId: status.project.projectId, opening: openReal(event, status.project.dir) };
    }
    const opened = await recent.opening;
    assert.equal(opened.ok, true, JSON.stringify(opened));
    return { ...status, project: opened };
  });
  return rawHandle(channel, handler);
};

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const within = (c) => async (expr, name = expr) => {
  for (let i = 0; i < 145; i++) {
    const value = await c.executeJavaScript(expr, true);
    if (value) return value;
    await wait(40);
  }
  throw Error('Timed out: ' + name);
};
const press = async (c, selector, label) => {
  const expression = '(() => {' +
    'const candidates=Array.from(document.querySelectorAll(' + JSON.stringify(selector) + '));' +
    'const node=' + (label ? 'candidates.find(b=>b.textContent.trim()===' + JSON.stringify(label) + ')' : 'candidates[0]') + ';' +
    'if(!node || node.disabled) return false; node.click(); return true;})()';
  await within(c)(expression, 'click ' + (label ?? selector)).catch((error) => {
    throw new Error('Could not click ' + (label ?? selector), { cause: error });
  });
};
const key = (c, name) => c.executeJavaScript('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:' +
  JSON.stringify(name) + ', bubbles:true, cancelable:true}))', true);
const popupVisible = '!!document.querySelector(".rec-popover[data-side]")';
const dockGeom = '(()=> {const r=document.querySelector("[data-recorder-dock]").getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()';
const state = (c) => c.executeJavaScript('window.api.invoke("recording:state")', true);
async function screenshot(target, name) {
  if (!screenshotRoot) return;
  await target.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))', true);
  target.invalidate();
  await wait(190);
  for (let i = 0; i < 10; i++) {
    const image = await target.capturePage();
    if (!image.isEmpty() && image.getSize().width >= 128 && image.getSize().height >= 55) { await writeFile(join(screenshotRoot, name + '.png'), image.toPNG()); return; }
    await wait(60);
  }
  if (target.isOffscreen()) {
    const image = await new Promise((resolve) => {
      const timer = setTimeout(() => { target.off('paint', painted); resolve(null); }, 850);
      function painted(_event, _dirty, next) {
        if (next.getSize().width < 128 || next.getSize().height < 55) return;
        clearTimeout(timer);
        target.off('paint', painted);
        resolve(next);
      }
      target.on('paint', painted);
      target.startPainting();
      target.invalidate();
    });
    if (image) { await writeFile(join(screenshotRoot, name + '.png'), image.toPNG()); return; }
  }
  const bounds = await target.executeJavaScript('({width:innerWidth,height:innerHeight})', true).catch(() => undefined);
  throw Error('No Electron screenshot: ' + name + ' (' + JSON.stringify(bounds) + ')');
}

app.once('browser-window-created', (_event, main) => {
  adapter = createAdapter(root, entry, preload, main);
  main.setContentSize(1440, 900);
  const contents = main.webContents;
  contents.once('did-finish-load', async () => {
    const ready = within(contents);
    contents.on('console-message', (event) => {
      if (event.level === 'error') console.error('RECORDER_RENDERER_ERROR', event.message);
    });
    const evaluate = (expr) => contents.executeJavaScript(expr, true);
    try {
      await ready('!!document.querySelector("[data-recorder-dock]")');
      await evaluate('(() => {const m=new EventTarget();const synthetic={' +
        'kind:"audioinput",deviceId:"fixture-mic",groupId:"fixture",label:"用于验证截断与系统缩放的长中文麦克风设备名称甲乙丙丁戊己庚辛"};' +
        'm.devices=[synthetic];m.enumerateDevices=async()=>m.devices;' +
        'm.getUserMedia=async()=>{throw new DOMException("synthetic denied","NotAllowedError")};' +
        'Object.defineProperty(navigator,"mediaDevices",{value:m});return true;})()');
      const sizes = [];
      assert.equal(await evaluate('document.querySelectorAll(".rec-dock__devices button[data-on=true]").length'), 0);
      const initialDock = await evaluate(dockGeom);
      await evaluate('document.querySelector(".rec-dock__grip").focus()');
      await key(contents, 'ArrowDown');
      await ready('document.querySelector(".rec-dock").style.transform.includes("12px")');
      assert.equal((await evaluate(dockGeom))[1], initialDock[1] + 12, 'keyboard grip moves the actual recording dock');
      await key(contents, 'Home');
      await ready('!document.querySelector(".rec-dock").style.transform');
      assert.deepEqual(await evaluate(dockGeom), initialDock);
      await screenshot(contents, 'recorder-idle-1440');
      await press(contents, '.rec-dock__sources button', '显示器');
      await ready('!!document.querySelector("dialog[open] .sp-card img")');
      await press(contents, 'dialog[open] .sp-card');
      await press(contents, 'dialog[open] button', '使用此来源');
      await ready('document.querySelector(".rec-dock__source-line")?.textContent.includes("合成显示器")');
      await press(contents, '.rec-dock__sources button', '窗口');
      await ready('document.querySelectorAll("dialog[open] .sp-card img").length===2');
      await press(contents, 'dialog[open] .sp-card');
      await press(contents, 'dialog[open] button', '取消');
      await ready('!document.querySelector("dialog[open]")');
      assert.match(await evaluate('document.querySelector(".rec-dock__source-line").textContent'), /合成显示器/);
      await press(contents, '.rec-dock__sources button', '区域');
      await ready('!!document.querySelector("dialog[open] .sp-region")');
      await press(contents, 'dialog[open] button', '选择区域');
      assert.equal(await evaluate('document.querySelector("dialog[open] .sp-dialog__actions .sp-primary").disabled'), true);
      await press(contents, 'dialog[open] .sp-dialog__actions button', '取消');
      assert.match(await evaluate('document.querySelector(".rec-dock__source-line").textContent'), /合成显示器/);
      await press(contents, '.rec-dock__sources button', '窗口');
      await ready('document.querySelectorAll("dialog[open] .sp-card img").length===2');
      await press(contents, 'dialog[open] .sp-card');
      await ready('Array.from(document.querySelectorAll("dialog[open] .sp-card img")).every(i=>i.naturalWidth>0) && !!document.querySelector("dialog[open] .sp-card[aria-pressed=true]")');
      await screenshot(contents, 'recorder-source-picker');
      await press(contents, 'dialog[open] button', '使用此来源');
      await ready('document.querySelector(".rec-dock__source-line")?.textContent.includes("浅色网页")');
      assert.equal(adapter.metrics().started, 0, 'source selection or cancellation must not start capture');

      for (const [width, height] of [[1440, 900], [960, 600]]) {
        main.setContentSize(width, height);
        await ready('Math.abs(innerWidth-' + width + ')<8 && Math.abs(innerHeight-' + height + ')<8');
        if (process.env.FOCUSCAST_RECORDER_SCALE === '1.5') assert.equal(await evaluate('devicePixelRatio'), 1.5);
        const normal = await evaluate(dockGeom);
        assert.equal(normal[2], 814, JSON.stringify(normal));
        assert.equal(normal[3], 92, JSON.stringify(normal));
        for (const side of ['below', 'above']) {
          // Place the real element near the two desktop viewport edges using a test-only transform.
          await evaluate('(() => {const el=document.querySelector("[data-recorder-dock]");el.style.transform="";const r=el.getBoundingClientRect();' +
            'el.style.transform="translateY("+(' + (side === 'below' ? '10' : 'innerHeight-101') + '-r.top)+"px)";return true;})()');
          const before = await evaluate(dockGeom);
          await press(contents, '.rec-dock__devices button');
          await ready(popupVisible);
          const result = await evaluate('(() => {const el=document.querySelector(".rec-popover");const r=el.getBoundingClientRect();' +
            'const hit=document.elementFromPoint(12,innerHeight/2);return {side:el.dataset.side,box:[r.x,r.y,r.right,r.bottom],' +
            'containsFullLabel:[...el.querySelectorAll(".rec-option")].some(b=>b.title.includes("甲乙丙丁")),' +
            'hasBackdrop:!!hit?.closest(".rec-popover")};})()');
          assert.deepEqual(await evaluate(dockGeom), before);
          assert.equal(result.side, side, JSON.stringify(result));
          assert.ok(result.box[0]>=7 && result.box[1]>=7 && result.box[2]<=width-7 && result.box[3]<=height-7, JSON.stringify(result));
          assert.equal(result.hasBackdrop, false, 'portal must not intercept clicks outside its bounds');
          await ready('!!document.querySelector("[title*=甲乙丙丁]")');
          if (side === 'below') await screenshot(contents, 'recorder-devices-' + width);
          await ready('document.activeElement?.getAttribute("role")==="radio"');
          await key(contents, 'ArrowDown');
          assert.equal(await evaluate('document.activeElement.getAttribute("role")'), 'radio');
          await key(contents, 'Escape');
          await ready('!document.querySelector(".rec-popover") && document.activeElement?.textContent.includes("麦克风")');
          sizes.push({ viewport: [width,height], dock: before, side, menu: result.box, dpr: await evaluate('devicePixelRatio') });
        }
        await evaluate('(document.querySelector("[data-recorder-dock]").style.transform="")');
      }

      await press(contents, '.rec-dock__devices button');
      await ready('!!document.querySelector("[title*=甲乙丙丁]")');
      await press(contents, '.rec-popover [title*=甲乙丙丁]');
      await ready('document.querySelector(".rec-dock__devices button")?.dataset.on==="true"');
      await press(contents, '.recording-controls__avPreview button', '试一下设备');
      await ready('!!document.querySelector(".recording-controls__avPreview [role=alert]")');
      await evaluate('navigator.mediaDevices.devices=[];navigator.mediaDevices.dispatchEvent(new Event("devicechange"));true');
      await ready('document.querySelector(".rec-dock__devices button")?.dataset.missing==="true"');
      await ready('document.querySelector(".rec-popover")?.textContent.includes("不会自动改录其他设备")');
      await press(contents, '.rec-popover [aria-label="不录制"]');
      await key(contents, 'Escape');
      await ready('!document.querySelector(".rec-popover")');
      assert.equal(await evaluate('document.querySelectorAll(".rec-dock__devices button[data-on=true]").length'), 0);

      await press(contents, '.rec-dock__record');
      await ready('document.querySelector(".rec-live")?.textContent.includes("秒后开始")');
      await press(contents, '.rec-live button', '取消');
      await ready('!!document.querySelector("[data-recorder-dock]")');
      assert.equal(adapter.metrics().started, 0);
      const priorExclusions = adapter.metrics().attempted;
      await press(contents, '[aria-label="30 fps"]');
      await press(contents, '.rec-dock__utility > button', '倒计时 3 s');
      await ready('!!document.querySelector(".rec-option[aria-label=不倒计时]")');
      await press(contents, '.rec-option[aria-label=不倒计时]');
      await press(contents, '.rec-dock__record');
      await ready('document.querySelector(".rec-live")?.textContent.includes("录制中")');
      for (let i = 0; i < 70 && adapter.metrics().attempted === priorExclusions; i++) await wait(40);
      assert.equal(adapter.metrics().attempted, priorExclusions + 1, 'simulated OS exclusion refused the overlay');
      assert.equal(BrowserWindow.getAllWindows().length, 1, 'failed exclusion must destroy the overlay');
      await press(contents, '.rec-live button', '放弃');
      await press(contents, '.rec-live button', '返回');
      await ready('document.querySelector(".rec-live")?.textContent.includes("录制中")');
      await press(contents, '.rec-live button', '放弃');
      await press(contents, '.rec-live button', '确认');
      await ready('!!document.querySelector("[data-recorder-dock]")');

      adapter.allowToolbar();
      await press(contents, '.rec-dock__record');
      const overlay = await (async () => {
        for (let i = 0; i < 100; i++) {
          const found = BrowserWindow.getAllWindows().find((w) => w.id !== main.id && w.isVisible() && w.webContents.getURL().endsWith('#/recording-controls'));
          if (found) return found;
          await wait(45);
        }
        throw Error('Native recorder window did not show: ' + JSON.stringify({ attempts: adapter.metrics().attempted,
          state: (await state(contents)).phase, windows: BrowserWindow.getAllWindows().map((w) => ({ id: w.id,
            visible: w.isVisible(), route: w.webContents.getURL().split('#').at(1) ?? 'home' })) }));
      })();
      // Ozone headless can create secondary frameless windows with a 1x1 initial surface.
      // Apply the agreed content size to the test window after its native shell becomes visible.
      const floating = overlay.webContents;
      if (process.platform === 'linux') {
        overlay.setContentSize(596, 78);
        const count = await floating.executeJavaScript('[innerWidth,innerHeight]', true);
        console.log('RECORDER_FIXTURE_OVERLAY_VIEWPORT', overlay.getContentSize(), count);
      }
      await within(floating)('!!document.querySelector(".rec-live [aria-label=添加人工标记]")');
      const overlayFacts={};
      const oldBounds=overlay.getBounds();
      const clockPoint=await floating.executeJavaScript(`(()=>{const b=document.querySelector('.rec-live__clock').getBoundingClientRect();
        return [Math.round(b.x+14),Math.round(b.y+b.height/2)];})()`);
      const originalPoint = [oldBounds.x+clockPoint[0],oldBounds.y+clockPoint[1]];
      const addMarkThroughOverlay=async ()=>{
        if(overlayAudit) {
          const xy=await floating.executeJavaScript(`(()=>{const r=document.querySelector('[aria-label=添加人工标记]').getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()`);
          const r=overlay.getBounds();
          adapter.input('mousedown',r.x+xy[0],r.y+xy[1]);
          await press(floating,'[aria-label=添加人工标记]');
          adapter.input('mouseup',r.x+xy[0],r.y+xy[1]);
        } else await press(floating,'[aria-label=添加人工标记]');
      };
      if(overlayAudit) {
        const waitFor=async (f)=>{for(let i=0;i<60&&!f();i++)await wait(35);assert.ok(f(),'drag state/position did not settle');};
        const cdp=floating.debugger;
        cdp.attach('1.3');
        const motion=(type,x,y)=>cdp.sendCommand('Input.dispatchMouseEvent',{
          type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1,
        });
        const originalFocus=main.isFocused();
        adapter.setMouse(...originalPoint);
        adapter.input('mousedown',...originalPoint);
        await motion('mousePressed',...clockPoint);
        await waitFor(()=>adapter.overlay.dragging);
        adapter.setMouse(originalPoint[0]+65,originalPoint[1]+103);
        adapter.input('mousemove',originalPoint[0]+65,originalPoint[1]+103);
        await motion('mouseMoved',clockPoint[0]+45,clockPoint[1]+10);
        await waitFor(()=>overlay.getBounds().y>=oldBounds.y+90);
        adapter.input('mouseup',originalPoint[0]+65,originalPoint[1]+120);
        await motion('mouseReleased',590,49); // over a different button: capture must suppress an accidental stop
        await waitFor(()=>!adapter.overlay.dragging);
        cdp.detach();
        const moved=overlay.getBounds();
        assert.equal(moved.x,oldBounds.x+65); assert.equal(moved.y,oldBounds.y+103);
        assert.equal((await state(contents)).phase,'recording');
        assert.equal(main.isFocused(),originalFocus);
        Object.assign(overlayFacts,{ before:oldBounds, moved, focusUnchanged:true, noAccidentalStop:true });
        // Main window is not entitled to move the floating window using the typed channel.
        assert.equal(await evaluate("window.api.invoke('recording:overlayDrag','begin').then(()=>false,()=>true)"),true);
      }
      adapter.advance(328);
      await addMarkThroughOverlay();
      await ready('document.querySelector("[aria-label=人工标记数量]")?.textContent==="01"');
      await screenshot(floating, 'recorder-floating-active');
      await press(floating, '.rec-live button', '暂停');
      await ready('document.querySelector(".rec-live")?.dataset.paused==="true"');
      const beforePause = (await state(contents)).duration;
      adapter.advance(2500);
      adapter.trigger('Ctrl+Alt+Shift+M');
      assert.equal((await state(contents)).duration, beforePause);
      assert.equal((await state(contents)).markerCount, 1);
      assert.equal(await floating.executeJavaScript('document.querySelector("[aria-label=添加人工标记]").disabled', true), true);
      await screenshot(floating, 'recorder-floating-paused');
      await press(floating, '.rec-live button', '继续');
      await ready('document.querySelector(".rec-live")?.dataset.paused==="false"');
      if(overlayAudit) {
        assert.deepEqual(overlay.getBounds(),overlayFacts.moved);
        adapter.input('mousedown',...originalPoint);
        adapter.input('mouseup',...originalPoint);
      }
      adapter.advance(2707);
      adapter.trigger('Ctrl+Alt+Shift+M');
      await ready('document.querySelector("[aria-label=人工标记数量]")?.textContent==="02"');
      adapter.advance(5487);
      await press(floating, '[aria-label=添加人工标记]');
      await ready('document.querySelector("[aria-label=人工标记数量]")?.textContent==="03"');
      adapter.advance(62);
      await press(floating, '[aria-label=添加人工标记]');
      await ready('document.querySelector("[aria-label=人工标记数量]")?.textContent==="04"');
      adapter.advance(63);
      await press(floating, '[aria-label=添加人工标记]');
      await ready('document.querySelector("[aria-label=人工标记数量]")?.textContent==="05"');
      adapter.advance(853);
      await adapter.blockWrites();
      await press(floating, '.rec-live button', '停止').catch((error) => {
        if (!overlay.isDestroyed()) throw error;
      });
      await ready('document.querySelector(".rec-notices [role=alert]")?.textContent.includes("工程没有保存成功")');
      const metrics = adapter.metrics();
      assert.equal(metrics.started, 2);
      assert.equal(metrics.avPrepare, 0, 'default private tracks never reach the A/V port');
      assert.deepEqual(metrics.settings.av, { mic: { enabled: false, deviceId: null }, systemAudio: false, webcam: { enabled: false, deviceId: null } });
      assert.equal(metrics.settings.keyboard, false);
      assert.equal(metrics.settings.source.id, 'window:111:0');
      assert.equal(metrics.settings.fps, 30);
      const journal = (await readFile(join(metrics.folder, 'recording-markers.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      const times = [.328, 3.035, 8.522, 8.584, 8.647];
      assert.deepEqual(journal.map(({t}) => t), times);
      await assert.rejects(readFile(join(metrics.folder, 'project.json')));
      await screenshot(contents, 'recorder-recoverable-save-error');
      await adapter.fixWrites();
      await press(contents, '.rec-recovery button', '重试保存工程');
      await ready('!!document.querySelector(".project-preview canvas[data-source-time]")');
      const saved = JSON.parse(await readFile(join(metrics.folder, 'project.json'), 'utf8'));
      assert.deepEqual(saved.manualMarkers, journal);
      if(overlayAudit) {
        const eventRows=(await readFile(join(metrics.folder,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
        const motions=eventRows.filter(e=>e.type==='move');
        const clicks=eventRows.filter(e=>e.type==='down'||e.type==='up');
        assert.equal(clicks.length,2,JSON.stringify(clicks));
        assert.equal(motions.length,1,JSON.stringify(motions));
        assert.deepEqual(clicks.map(e=>e.type),['down','up']);
        assert.equal(saved.zoomSegments.length,1);
        assert.equal(saved.zoomSegments[0].origin,'auto');
        Object.assign(overlayFacts,{ fileMoves:motions.length,fileButtons:clicks.length,automaticSegments:saved.zoomSegments.length,
          markerOnceForFirstClick:journal.filter(m=>m.t===.328).length,totalManualMarkers:journal.length,pausedPositionPreserved:true });
        if(screenshotRoot) await writeFile(join(screenshotRoot,'floating-drag.json'),JSON.stringify(overlayFacts,null,2)+'\n');
      }
      assert.equal(adapter.metrics().started, 2, 'save retry must not recapture');
      assert.equal(adapter.metrics().stopped, 2);
      await screenshot(contents, 'recorder-saved-studio');
      if (fullChain) {
        const { exerciseNightChain }=require('./night-chain.cjs');
        const waitForChain = async (expr,name=expr) => {
          const end=Date.now()+35_000;
          while(Date.now()<end){
            if(await evaluate(expr))return;
            await wait(50);
          }
          throw Error('Timed out in integrated chain: '+name);
        };
        await exerciseNightChain({contents,root,folder:metrics.folder,screenshotRoot,ready:waitForChain,press,screenshot,saved});
      }
      if (screenshotRoot) await writeFile(join(screenshotRoot, 'recorder-measurements.json'),
        JSON.stringify({ environment: process.platform, electron: process.versions.electron, sizes, markerSourceSeconds: times,
          pauseMs: 2500, captureCount: metrics.started, simulatedDenial: true, failedProjectFileWasAbsent: true }, null, 2) + '\n');
      await adapter.close();
      console.log('RECORDER_E2E_PASS', JSON.stringify({ sizes, markerSourceSeconds: times }));
      process.exit(0);
    } catch (error) {
      console.error('RECORDER_E2E_FAIL', error, error?.cause);
      await screenshot(contents, 'recorder-smoke-error').catch(() => undefined);
      process.exit(1);
    }
  });
});
require(join(process.cwd(), 'out', 'main', 'index.js'));
