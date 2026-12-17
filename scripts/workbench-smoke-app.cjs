// Electron-only visual smoke against generated files. No desktop, camera, microphone or native input.
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, nativeImage } = require('electron');
const { readFile, readdir, writeFile } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const fixture = process.env.FOCUSCAST_WORKBENCH_FIXTURE;
if (!fixture) throw new Error('This harness requires synthetic assets');
const output = process.env.FOCUSCAST_WORKBENCH_SCREENSHOTS;
const displayTitle = 'Dotcue · 落点';
const startAppName = app.getName();
let overlayPhase = 'recording';

app.setPath('userData', join(fixture,'userdata'));
app.setPath('videos', join(fixture,'videos'));
desktopCapturer.getSources = async () => [];
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(fixture, 'Workbench Demo')] });
const original = ipcMain.handle.bind(ipcMain);
const metadata = require('../package.json');
ipcMain.handle = (channel, handler) => {
  if (channel === 'recording:state') return original(channel, (event) => {
    if (!event.sender.getURL().endsWith('#/recording-controls')) return { phase: 'idle', duration: 0, remaining: 0, warnings: [] };
    return { phase: overlayPhase, duration: 123, remaining: 0, warnings: [] };
  });
  if (channel === 'app:getVersion') return original(channel, () => metadata.version);
  if (channel === 'capture:listSources') {
    return original(channel, async () => Promise.all(['light','dark'].map(async (name, i) => ({
      id: `screen:${i}:0`, kind: 'monitor', name: i === 0 ? '示例显示器 · 文档' : '示例显示器 · 编辑器',
      scaleFactor: 1, displayId: i + 1, isPrimary: i === 0, boundsPhysical: { x: i * 960, y: 0, width: 960, height: 540 },
      thumbnailDataUrl: 'data:image/png;base64,' + (await readFile(join(fixture, name + '.png'))).toString('base64'),
    }))));
  }
  if (channel === 'capture:getCapabilities') {
    return original(channel, () => ({ ffmpegVersion: '9.0', ffmpegPath: 'synthetic-only', gfxcapture: true, ddagrab: true, uiohook: true }));
  }
  return original(channel, handler);
};
app.once('browser-window-created', (_event, window) => {
  const contents = window.webContents;
  const startingColor = window.getBackgroundColor();
  const startingTitle = window.getTitle();
  contents.setBackgroundThrottling(false);
  window.setContentSize(1440, 900);
  contents.once('did-finish-load', async () => {
    const evaluate = (s) => contents.executeJavaScript(s, true);
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitUntil = async (script) => {
      for (let i = 0; i < 120; i++) {
        const value = await evaluate(script);
        if (value) return value;
        await delay(65);
      }
      throw Error('Missing visual state: ' + script);
    };
    const snapshot = async (name, ensureSource = false) => {
      if (!output) return;
      const bounds = ensureSource ? await evaluate(`(() => {
        const b=document.querySelector('.sp-card__thumb img').getBoundingClientRect();
        return { x:b.left+b.width/2, y:b.top+b.height/2, viewport:innerWidth };
      })()`) : null;
      // The headless compositor can initially return an older surface than the accessible DOM.
      // For the capture desk, require the bright synthetic source on the captured surface itself.
      for (let i=0; i<14; i++) {
        await delay(150);
        const result = await contents.capturePage();
        if (result.isEmpty()) continue;
        if (bounds) {
          const {width, height} = result.getSize();
          const pixels = result.toBitmap();
          const scale=width/bounds.viewport;
          let rendered=false;
          for(const dx of [-26,0,26]) for(const dy of [-22,0,22]) {
            const x=Math.round(bounds.x*scale+dx), y=Math.round(bounds.y*scale+dy);
            if(x<0||x>=width||y<0||y>=height) continue;
            const at=(y*width+x)*4;
            rendered ||= (pixels[at] + pixels[at+1] + pixels[at+2]) > 545;
          }
          if(!rendered) continue;
        }
        await writeFile(join(output, `${name}.png`), result.toPNG());
        return;
      }
      throw Error('Electron did not paint the expected screenshot: '+name);
    };
    const choose = async (time) => {
      await evaluate(`(() => {
        const input = document.querySelector('.project-preview__seek input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,String(${time}));
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await waitUntil(`Math.abs(Number(document.querySelector('canvas')?.dataset.sourceTime)-${time})<.02`);
    };
    try {
      await waitUntil("document.querySelectorAll('.sp-card img').length === 2 && document.querySelectorAll('.sp-card img')[0].naturalWidth > 0");
      const width = await evaluate('innerWidth');
      assert.equal(startingTitle, displayTitle);
      const paintedColor = window.getBackgroundColor();
      assert.equal(await evaluate("getComputedStyle(document.body).backgroundColor"), 'rgb(19, 20, 18)');
      assert.equal(paintedColor.toLowerCase().slice(0,7), '#131412');
      assert.equal(window.getTitle(), displayTitle);
      assert.equal(app.getName(), startAppName, 'changing display name must not change native app identity');
      assert.equal(app.getPath('userData'), join(fixture, 'userdata'), 'profile root must remain stable');
      const lockup = await evaluate("document.querySelector('.brand-lockup[aria-label]')?.getAttribute('aria-label')");
      assert.equal(lockup, displayTitle);
      await waitUntil("document.querySelector('.dotcue-lockup__mark')?.naturalWidth > 0");
      assert.ok(await evaluate("getComputedStyle(document.querySelector('.dotcue-lockup__wordmark')).maskImage.includes('url(')"));
      const chunks = join(process.cwd(), 'out/main/chunks');
      const icons = await readdir(chunks);
      const png = icons.find(name => /^dotcue-.*\.png$/.test(name));
      const ico = icons.find(name => /^dotcue-.*\.ico$/.test(name));
      assert.ok(png && ico, 'both window icons are emitted in the main bundle');
      assert.deepEqual(nativeImage.createFromPath(join(chunks, png)).getSize(), { width: 256, height: 256 });
      assert.ok(width >= 1020, 'desktop layout viewport');
      await evaluate("document.querySelector('.sp-card').click()");
      await waitUntil("document.querySelector('.sp-card').getAttribute('aria-pressed')==='true'");
      await waitUntil("Boolean(document.querySelector('.home__settings .recording-controls__primary:enabled'))");
      await snapshot('01-capture-desk',true);
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await waitUntil("document.activeElement?.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle !== 'none'");
      await snapshot('06-keyboard-focus');
      await evaluate("(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(type, init) { return get.call(this, type, type === 'webgl2' ? {...init, preserveDrawingBuffer:true} : init) }; })()");
      await evaluate("document.querySelector('.ope-entry__button').click()");
      await waitUntil("Boolean(document.querySelector('canvas[data-source-time]'))");
      await evaluate("document.querySelector('.export-panel').open = true");
      await choose(.4);
      const frameProof = () => evaluate(`(() => {
        const canvas = document.querySelector('canvas[data-source-time]');
        const gl = canvas.getContext('webgl2');
        const bytes = new Uint8Array(canvas.width*canvas.height*4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
        let digest = 2166136261;
        for(const v of bytes) digest = Math.imul(digest^v,16777619);
        const box = canvas.getBoundingClientRect();
        return { width:canvas.width, height:canvas.height, visible:[box.width,box.height], digest };
      })()`);
      const light = await frameProof();
      const first = await evaluate(`(() => {
        const box=document.querySelector('.project-preview__stage');
        const controls=document.querySelector('.project-preview__inspector');
        const stage = box.getBoundingClientRect();
        const panel = controls.getBoundingClientRect();
        const timeline = document.querySelector('.timeline').getBoundingClientRect();
        const bg = getComputedStyle(document.querySelector('.bench-bar')).backgroundColor;
        return { stage:stage.width, panel:panel.width, sideBySide:panel.left>stage.left && panel.top<stage.bottom, timelineBelow:timeline.top>=stage.bottom,
          bg, title:document.title, viewport:innerWidth };
      })()`);
      assert.ok(first.sideBySide && first.timelineBelow && first.stage > 1.9 * first.panel, JSON.stringify(first));
      assert.equal(first.title, displayTitle);
      assert.equal(first.bg, 'rgb(27, 28, 25)');
      const scrolls = "(() => {const lane=document.querySelector('.timeline__scroll');return lane.scrollWidth-lane.clientWidth>2;})()";
      assert.equal(await evaluate(scrolls), false, 'all tracks fit at the default 1× zoom');
      const zoom = (value) => evaluate(`(() => {
        const select=document.querySelector('[aria-label="时间轴缩放"]'); select.value=${JSON.stringify(value)};
        select.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await zoom('4');
      await waitUntil(scrolls);
      await zoom('1');
      await waitUntil(`!(${scrolls})`);
      await snapshot('02-editor-light');
      await choose(3.2);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.bench-bar')).backgroundColor"), first.bg);
      await snapshot('03-editor-dark');
      const dark = await frameProof();
      assert.notEqual(light.digest, dark.digest, 'light and dark scenes should not render identical pixels');
      window.setContentSize(960, 600);
      await waitUntil("innerWidth < 1040");
      assert.equal(await evaluate(`(() => {
        const stage = document.querySelector('.project-preview__workbench').getBoundingClientRect();
        const timeline = document.querySelector('.timeline').getBoundingClientRect();
        const inspector = document.querySelector('.project-preview__inspector').getBoundingClientRect();
        return timeline.top >= stage.bottom && inspector.top >= timeline.bottom;
      })()`), true, 'narrow layout preserves the preview → timeline → settings order');
      await snapshot('04-editor-compact');
      const compact = await frameProof();
      const dpr = await evaluate('devicePixelRatio');
      const route = new BrowserWindow({
        width: 480, height: 148, show: false, frame: false, skipTaskbar: true,
        title: displayTitle + ' | 录制控制台',
        backgroundColor: '#131412',
        webPreferences: { preload: join(process.cwd(),'out/preload/index.js'), sandbox:true, contextIsolation:true, nodeIntegration:false },
      });
      try {
        route.setContentSize(480, 148);
        route.webContents.setBackgroundThrottling(false);
        await route.loadURL(pathToFileURL(join(process.cwd(),'out/renderer/index.html')).href + '#/recording-controls');
        let recordingText;
        for (let i=0; i<30; i++) {
          recordingText = await route.webContents.executeJavaScript('document.body.innerText');
          if (recordingText.includes('02:03')) break;
          await delay(50);
        }
        assert.ok(recordingText.includes('02:03') && recordingText.includes('暂停'), 'synthetic recording route has real controls');
        assert.equal(route.getTitle(), displayTitle + ' | 录制控制台');
        if (output) {
          route.showInactive();
          let image;
          for (let i=0; i<10; i++) {
            await delay(100);
            image = await route.webContents.capturePage();
            if (!image.isEmpty() && image.getSize().width >= 400) break;
          }
          assert.ok(image && image.getSize().width >= 400, 'recording route must paint a full window');
          await writeFile(join(output,'05-recording-route.png'), image.toPNG());
        }
        overlayPhase = 'paused';
        await delay(250);
        assert.ok((await route.webContents.executeJavaScript('document.body.innerText')).includes('继续'));
      } finally { route.destroy(); }
      const brandEvidence = { ...first, dpr, light, dark, compact, startingColor, paintedColor, startingTitle };
      if (output) await writeFile(join(output, 'brand-metrics.json'), JSON.stringify(brandEvidence, null, 2) + '\n');
      console.log('WORKBENCH_E2E_PASS', JSON.stringify(brandEvidence));
      process.exit(0);
    } catch (error) {
      console.error('WORKBENCH_E2E_FAIL', error);
      process.exit(1);
    }
  });
});
require(join(process.cwd(), 'out/main/index.js'));
