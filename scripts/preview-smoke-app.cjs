// Runs only via preview.smoke.test.ts against a temporary, synthesized project. No desktop input.
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, session } = require('electron');
const path = require('node:path');
const { readFile, readdir } = require('node:fs/promises');
const assert = require('node:assert/strict');
const root = process.cwd();
const fixture = process.env.FOCUSCAST_PREVIEW_FIXTURE;
if (!fixture) throw new Error('This harness requires a synthetic fixture directory');
app.setPath('userData', path.join(fixture, 'userdata'));
if (process.env.FOCUSCAST_SMOKE_CATALOG === '1') app.setPath('videos', path.join(fixture, 'videos'));
dialog.showOpenDialog = async (_win, options) => ({ canceled: false, filePaths: [
  options?.title === '选择背景图片' ? path.join(fixture, 'synthetic-background.png') :
    options?.properties?.includes('openFile') ? path.join(fixture, 'Dotcue-preset.json') : fixture,
] });
let saves = 0;
dialog.showSaveDialog = async (_win, options) => ({ canceled: false,
  filePath: path.join(fixture, options.defaultPath.endsWith('.json') ? options.defaultPath : ++saves === 3 ? 'Cancelled.mp4' : options.defaultPath) });
const comparisonFrames = [0, 4, 10];
const exportHashes = new Map();
if (process.env.FOCUSCAST_SMOKE_EXPORT === '1') {
  const nativeHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => nativeHandle(channel, channel === 'export:workerFrame'
    ? (event, index, bytes) => {
      if (comparisonFrames.includes(index) && !exportHashes.has(index)) {
        let hash = 2166136261;
        for (const v of bytes) hash = Math.imul(hash ^ v, 16777619);
        exportHashes.set(index, hash);
      }
      return handler(event, index, bytes);
    } : handler);
}
if (process.env.FOCUSCAST_SMOKE_EXPORT === '1' || process.env.FOCUSCAST_SMOKE_CATALOG === '1') app.getAppPath = () => fixture;
desktopCapturer.getSources = async () => [];
// Observe the actual Electron session hook, without initiating a network request or recording URLs.
let outbound = 0;
let watched = false;
if (process.env.FOCUSCAST_SMOKE_OFFLINE === '1') {
  void app.whenReady().then(() => {
    const requests = session.defaultSession.webRequest;
    const register = requests.onBeforeRequest.bind(requests);
    requests.onBeforeRequest = (listener) => {
      watched = true;
      return register((details, callback) => {
        try {
          const target = new URL(details.url);
          if (/^(?:https?|wss?|ftp):$/.test(target.protocol) || (target.protocol === 'file:' && target.host)) outbound++;
        } catch { outbound++; }
        listener(details, callback);
      });
    };
  });
}
let firstWindow = true;
app.on('browser-window-created', async (_event, window) => {
  if (!firstWindow) return;
  firstWindow = false;
  const errors = [];
  const wc = window.webContents;
  // Seeking is scheduled on animation frames. Concurrent Windows tests can cover this window.
  wc.setBackgroundThrottling(false);
  wc.on('console-message', (details) => {
    if (details.level === 'error') errors.push(details.message);
  });
  wc.once('did-finish-load', async () => {
    const evalIn = s => wc.executeJavaScript(s, true);
    const probe = async (script, ms=8000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const result = await evalIn(script);
        if (result) return result;
        await new Promise(r=>setTimeout(r, 50));
      }
      throw Error('Timed out: '+script+' '+JSON.stringify(await evalIn(`({status:document.body.innerText,video:[document.querySelector("video")?.readyState,document.querySelector("video")?.currentTime,document.querySelector("video")?.error?.message]})`))+' '+errors.join('\n'));
    };
    const digest = async () => evalIn(`(() => {
      const c=document.querySelector('canvas'), gl=c.getContext('webgl2');
      const pixels=new Uint8Array(c.width*c.height*4);
      gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let hash=2166136261;
      for (let y=c.height-1;y>=0;y--) for (let x=0;x<c.width*4;x++) hash=Math.imul(hash^pixels[y*c.width*4+x],16777619);
      return hash;
    })()`);
    const seek = async (outputTime, sourceTime) => {
      await evalIn(`(() => {
        const input = document.querySelector('input[type="range"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, String(${outputTime}));
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await probe(`document.querySelector("video")?.readyState >= 2 && !document.querySelector("video").seeking && Math.abs(document.querySelector("video").currentTime-${sourceTime}) < .035 && Math.abs(Number(document.querySelector('canvas')?.dataset.sourceTime)-${sourceTime}) < .002`);
      await new Promise(r=>setTimeout(r, 100));
    };
    try {
      await evalIn(`(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(t, a) { return get.call(this, t, t === "webgl2" ? {...a,preserveDrawingBuffer:true} : a); }; })()`);
      if (process.env.FOCUSCAST_SMOKE_CATALOG === '1') {
        const recover = "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='恢复屏幕画面')";
        await probe(`Boolean(${recover})`);
        await evalIn(`${recover}.click()`);
        await probe("document.querySelector('video')?.readyState >= 2 && document.body.innerText.includes('已恢复屏幕画面')", 10000);
        await evalIn("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='返回首页').click()");
        await probe("document.querySelector('.recent-projects__card')?.textContent.includes('合成断录')");
        await probe("document.querySelector('.recent-projects__card img')?.naturalWidth > 0");
        await evalIn("document.querySelector('.recent-projects__card').click()");
        await probe("document.querySelector('video')?.readyState >= 2");
        await evalIn("Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='返回首页').click()");
        await probe("Boolean(document.querySelector('.home'))");
        console.log('CATALOG_E2E_PASS');
      }
      await probe(`!!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('打开工程'))`);
      await evalIn(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('打开工程')).click()`);
      await probe(`document.querySelector("video")?.readyState >= 2 && document.querySelector("canvas").width >= 1000`);
      await evalIn(`document.querySelector('video').addEventListener('error', () => { throw Error('Decoder failure'); })`);
      await seek(1.55,1.55);
      const before = await digest();
      await seek(0.25,0.25);
      const different = await digest();
      assert.notEqual(before,different,'the same pixels were drawn at unrelated times');
      await seek(1.55,1.55);
      const after = await digest();
      assert.equal(before,after,'the same seek does not yield the same pixels');
      await seek(2.65,3.9);
      const rate = await evalIn(`document.querySelector('video').playbackRate`);
      assert.equal(rate,2);
      await seek(2.15,2.15);
      await evalIn(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='播放').click()`);
      const cutAfter = await probe(`document.querySelector('video').currentTime>3.4 && !document.querySelector('video').seeking && document.querySelector('video').currentTime`);
      await evalIn(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='暂停')?.click()`);
      assert.equal(await evalIn(`document.querySelector('video').paused`),true);
      const button = (name, within = 'button') => evalIn(`Array.from(document.querySelectorAll(${JSON.stringify(within)})).find(b=>b.textContent===${JSON.stringify(name)}).click()`);
      const useTool = (name) => evalIn(`(() => {
        const b=[...document.querySelectorAll('.studio-rail button')].find(b=>b.textContent.trim()===${JSON.stringify(name)});
        if (b && b.getAttribute('aria-pressed')!=='true') b.click();
        return Boolean(b);
      })()`);
      await seek(3.2, 5);
      await button('添加缩放');
      await probe("document.querySelectorAll('.timeline__item').length === 2");
      await button('撤销');
      await probe("document.querySelectorAll('.timeline__item').length === 1");
      await button('重做');
      await probe("document.querySelectorAll('.timeline__item').length === 2");
      await useTool('画面');
      await evalIn(`(() => {
        const pick = document.querySelector('select[aria-label="画幅"]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(pick,'9:16');
        pick.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await probe("document.querySelector('canvas').height > document.querySelector('canvas').width");
      await button('撤销');
      await probe("document.querySelector('canvas').width > document.querySelector('canvas').height");
      if (process.env.FOCUSCAST_SMOKE_PRESETS === '1') {
        await evalIn("document.querySelector('[aria-controls=studio-presets]')?.click(); document.querySelector('.preset-panel').open = true; true");
        await probe("document.querySelector('[aria-label=选择预设]').options.length >= 6");
        const choose = (id) => evalIn(`(() => {
          const select = document.querySelector('[aria-label=选择预设]');
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(id)});
          select.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
        await choose('builtin_portrait');
        await button('应用样式');
        await probe("document.querySelector('canvas').height > document.querySelector('canvas').width");
        assert.equal(await evalIn("document.querySelectorAll('.timeline__item').length"),2);
        await button('撤销');
        await probe("document.querySelector('canvas').width > document.querySelector('canvas').height");
        await evalIn("document.querySelector('[aria-label=预设名称]').focus()");
        await wc.insertText('纯合成样式');
        await probe("Array.from(document.querySelectorAll('.preset-panel button')).some(b=>b.textContent==='保存当前样式'&&!b.disabled)");
        await button('保存当前样式','.preset-panel button');
        const custom = await probe("Array.from(document.querySelector('[aria-label=选择预设]').options).find(o=>o.textContent==='纯合成样式')?.value");
        await choose(custom);
        await button('导出 JSON');
        const ready = async () => {
          for (let i=0;i<60;i++) {
            try { return JSON.parse(await readFile(path.join(fixture,'Dotcue-preset.json'),'utf8')); } catch {}
            await new Promise(r=>setTimeout(r,35));
          }
          throw Error('No saved preset JSON');
        };
        assert.equal((await ready()).id, custom);
        await probe("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='删除预设' && !b.disabled)");
        await button('删除预设');
        await probe("document.querySelector('[aria-label=选择预设]').options.length === 6");
        await button('导入 JSON');
        await probe("document.querySelector('[aria-label=选择预设]').options.length === 7");
        await choose(custom);
        await button('设为录制默认');
        await probe("Array.from(document.querySelector('[aria-label=选择预设]').options).some(o=>o.value&&o.textContent.includes('纯合成样式 ★'))");
        await evalIn("document.querySelector('[aria-controls=studio-presets]')?.click(); true");
        console.log('PRESETS_E2E_PASS');
      }
      if (process.env.FOCUSCAST_SMOKE_OVERLAYS === '1') {
        await useTool('标注');
        await evalIn("document.querySelector('.overlay-editor:not(.preset-panel)').open = true");
        await seek(1.56, 1.56);
        await probe("document.querySelector('canvas').dataset.webcamReady === 'true'");
        const pip = await digest();
        await seek(1.018, 1.018);
        await button('左右分屏');
        assert.equal(await evalIn("document.querySelector('[aria-label=摄像头布局时间轴] button').textContent"),'左右分屏');
        await seek(1.56, 1.56);
        await probe("document.querySelector('canvas').dataset.webcamReady === 'true'");
        assert.notEqual(await digest(), pip, 'a real decoded stream should render in the split layout');
        await button('撤销');
        await seek(1.56, 1.56);
        await probe("document.querySelector('canvas').dataset.webcamReady === 'true'");
        assert.equal(await digest(), pip, 'undo returns to the same camera pixels');

        await seek(1.018, 1.018);
        await button('添加打码');
        await button('添加文字');
        await probe("document.querySelectorAll('[aria-label=标注时间轴] button').length === 2");
        await seek(1.56, 1.56);
        assert.notEqual(await digest(), pip, 'redaction and label change output pixels');
        await evalIn("document.querySelectorAll('.overlay-editor fieldset')[1].querySelector('input[type=checkbox]').click()");
        await seek(1.57, 1.57);
        const keys = await digest();
        await button('添加隐藏区间');
        // It starts at the playhead and completely masks the otherwise visible shortcut.
        await seek(1.64, 1.64);
        assert.notEqual(await digest(), keys, 'the on-screen shortcut is hidden in the masked interval');
        await button('撤销');
        await seek(1.57, 1.57);
        assert.equal(await digest(), keys, 'undo restores the exact shortcut and composed pixels');
        console.log('OVERLAYS_E2E_PASS');
      }
      if (process.env.FOCUSCAST_SMOKE_SPLIT === '1') {
        await useTool('镜头');
        await seek(1.55, 1.55);
        await evalIn("document.querySelector('.timeline__shot').click()");
        await button('在预览中设定焦点');
        const readBox = "document.querySelector('[data-focus-x]')?.dataset.focusX";
        const originalX = await evalIn(readBox);
        assert.notEqual(originalX, null);
        assert.notEqual(originalX, undefined);
        await evalIn("document.querySelector('.project-preview__stage canvas').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
        await probe(`Math.abs(Number(${readBox})-(${Number(originalX)}-.01))<1e-6`);
        await button('撤销');
        await probe(`(${readBox})===${JSON.stringify(originalX)}`);
        await button('取消选点');
        await seek(1.75, 1.75);
        const full = await evalIn("Number(document.querySelector('.project-preview__seek input').max)");
        const key = (name) => evalIn(`document.querySelector('.timeline').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(name)},bubbles:true}))`);
        await key('s');
        await probe("document.querySelectorAll('.timeline__clip').length === 2 && Boolean(document.querySelector('.timeline__clip[data-selected=true]'))");
        assert.equal(await evalIn("Number(document.querySelector('.project-preview__seek input').max)"),full,'split is not a cut');
        await key('Delete');
        await probe("Math.abs(Number(document.querySelector('.project-preview__seek input').max)-1.75)<.01");
        await button('撤销');
        await probe(`Math.abs(Number(document.querySelector('.project-preview__seek input').max)-${full})<.01`);
        console.log('SPLIT_E2E_PASS');
      }
      if (process.env.FOCUSCAST_SMOKE_ASSET === '1') {
        const trimEdge = `document.querySelector('[aria-label="拖动视频开头"]')`;
        await evalIn(`${trimEdge}.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`);
        await probe("document.querySelectorAll('.timeline__cut').length === 2");
        await button('撤销');
        await probe("document.querySelectorAll('.timeline__cut').length === 1");
        await useTool('画面');
        await evalIn("Array.from(document.querySelectorAll('details')).find(d=>d.textContent.includes('画面风格与镜头细节')).open=true");
        await seek(1.02, 1.02);
        const plain = await digest();
        await button('选择背景图片…');
        await probe("document.querySelector('canvas').dataset.backgroundReady === 'true'");
        await seek(1.02, 1.02);
        assert.notEqual(await digest(), plain, 'local image must change composed pixels');
        await button('撤销');
        await probe("document.querySelector('canvas').dataset.backgroundReady === 'false'");
        await seek(1.02, 1.02);
        assert.equal(await digest(), plain, 'undo restores the same prior background');
        await button('重做');
        await probe("document.querySelector('canvas').dataset.backgroundReady === 'true'");
        console.log('ASSET_E2E_PASS');
      }
      if (process.env.FOCUSCAST_SMOKE_EXPORT === '1') {
        // Test exact composition times inside the decoded video frames, not the decoder's
        // ambiguous boundary between two neighboring H.264 PTS values.
        const trim = 1.013;
        await seek(trim, trim);
        await evalIn("document.querySelector('.timeline__range-toggle')?.click(); true");
        await button('修剪开头');
        await probe("!!document.querySelector('.timeline__cut')");
        await seek(.45, trim + .45);
        await button('修剪结尾');
        await probe("Math.abs(Number(document.querySelector('.project-preview__seek input').max) - .45) < .015");
        const previewHashes = new Map();
        for (const frame of [...comparisonFrames].reverse()) {
          await seek(frame / 30, trim + frame / 30);
          previewHashes.set(frame, await digest());
        }
        await evalIn("document.querySelector('.export-panel').open = true");
        await evalIn(`(() => {
          const select = document.querySelector('.export-panel select');
          if (select.value !== 'mp4') throw Error('Unexpected default export format');
        })()`);
        await button('保存导出…');
        await probe("document.querySelector('.export-panel').innerText.includes('已导出 Dotcue.mp4')", 24000);
        assert.equal((await readdir(fixture)).some(x => x.startsWith('.focuscast-export-')), false,
          'completed state must not be visible before cleanup finishes');
        for (const frame of comparisonFrames) assert.equal(exportHashes.get(frame), previewHashes.get(frame),
          `frame ${frame}: same source time and resolution should match pixel-for-pixel before encoding`);
        await evalIn(`(() => {
          const select = document.querySelector('.export-panel select');
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'gif');
          select.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
        await evalIn(`(() => {
          const width = document.querySelector('.export-panel input[type="number"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(width,'320');
          width.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await button('保存导出…');
        await probe("document.querySelector('.export-panel').innerText.includes('已导出 Dotcue.gif')", 24000);
        await evalIn(`(() => {
          const settings = document.querySelector('.export-panel select');
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(settings,'mp4');
          settings.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
        await button('保存导出…');
        await probe("Array.from(document.querySelectorAll('.export-panel button')).some(b=>b.textContent==='取消导出')");
        const deadline = Date.now() + 2000;
        await button('取消导出');
        await probe("document.querySelector('.export-panel').innerText.includes('已取消导出')", 2000);
        assert.ok(Date.now() <= deadline, 'cancellation took longer than two seconds');
        assert.equal((await readdir(fixture)).some(x => x.startsWith('.focuscast-export-')), false,
          'cancelled state must not be visible before cleanup finishes');
        console.log('EXPORT_E2E_PASS');
      }
      await button('返回首页');
      await probe(`!document.querySelector('video') && !!document.querySelector('.home')`);
      const saved = JSON.parse(await readFile(path.join(fixture, 'project.json'), 'utf8'));
      assert.equal(saved.zoomSegments.length, 2);
      assert.equal(saved.style.aspect, '16:9');
      if (process.env.FOCUSCAST_SMOKE_SPLIT === '1') {
        assert.equal(saved.formatVersion, 2);
        assert.deepEqual(saved.videoSplits, [1.75]);
        assert.equal((await readdir(path.join(fixture,'backups'))).some((name)=>name.startsWith('project.v1.')), true);
      }
      assert.deepEqual(errors,[]);
      if (process.env.FOCUSCAST_SMOKE_OFFLINE === '1') {
        assert.equal(watched, true, 'network request monitoring was attached');
        assert.equal(outbound, 0, 'no outbound requests during actual Electron open/edit/export');
        console.log('OFFLINE_E2E_PASS');
      }
      console.log('PREVIEW_E2E_PASS '+JSON.stringify({decode:'H.264 MP4',sameSeekPixels:before===after,differentSeekPixels:before!==different,rate,cutAfter}));
      process.exit(0);
    } catch (error) {
      console.error('PREVIEW_E2E_FAIL',error,errors);
      process.exit(1);
    }
  });
});
require(path.join(root,'out/main/index.js'));
