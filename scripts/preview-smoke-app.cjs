// Runs only via preview.smoke.test.ts against a temporary, synthesized project. No desktop input.
const { app, BrowserWindow, desktopCapturer, dialog } = require('electron');
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const assert = require('node:assert/strict');
const root = process.cwd();
const fixture = process.env.FOCUSCAST_PREVIEW_FIXTURE;
if (!fixture) throw new Error('This harness requires a synthetic fixture directory');
app.setPath('userData', path.join(fixture, 'userdata'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
desktopCapturer.getSources = async () => [];
app.on('browser-window-created', async (_event, window) => {
  const errors = [];
  const wc = window.webContents;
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
      for (const n of pixels) hash=Math.imul(hash^n,16777619);
      return hash;
    })()`);
    const seek = async (outputTime, sourceTime) => {
      await evalIn(`(() => {
        const input = document.querySelector('input[type="range"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, String(${outputTime}));
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await probe(`document.querySelector("video")?.readyState >= 2 && !document.querySelector("video").seeking && Math.abs(document.querySelector("video").currentTime-${sourceTime}) < .035`);
      await new Promise(r=>setTimeout(r, 100));
    };
    try {
      await evalIn(`(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(t, a) { return get.call(this, t, t === "webgl2" ? {...a,preserveDrawingBuffer:true} : a); }; })()`);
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
      const button = (name) => evalIn(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(name)}).click()`);
      await seek(3.2, 5);
      await button('添加缩放');
      await probe("document.querySelectorAll('.timeline__item').length === 2");
      await button('撤销');
      await probe("document.querySelectorAll('.timeline__item').length === 1");
      await button('重做');
      await probe("document.querySelectorAll('.timeline__item').length === 2");
      await evalIn(`(() => {
        const pick = document.querySelector('.timeline select[aria-label="画幅"]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(pick,'9:16');
        pick.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await probe("document.querySelector('canvas').height > document.querySelector('canvas').width");
      await button('撤销');
      await probe("document.querySelector('canvas').width > document.querySelector('canvas').height");
      await button('返回首页');
      await probe(`!document.querySelector('video') && !!document.querySelector('.home')`);
      const saved = JSON.parse(await readFile(path.join(fixture, 'project.json'), 'utf8'));
      assert.equal(saved.zoomSegments.length, 2);
      assert.equal(saved.style.aspect, '16:9');
      assert.deepEqual(errors,[]);
      console.log('PREVIEW_E2E_PASS '+JSON.stringify({decode:'H.264 MP4',sameSeekPixels:before===after,differentSeekPixels:before!==different,rate,cutAfter}));
      process.exit(0);
    } catch (error) {
      console.error('PREVIEW_E2E_FAIL',error,errors);
      process.exit(1);
    }
  });
});
require(path.join(root,'out/main/index.js'));
