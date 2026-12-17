// Electron-only visual smoke against generated files. No desktop, camera, microphone or native input.
const { app, desktopCapturer, dialog, ipcMain } = require('electron');
const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const fixture = process.env.FOCUSCAST_WORKBENCH_FIXTURE;
if (!fixture) throw new Error('This harness requires synthetic assets');
const output = process.env.FOCUSCAST_WORKBENCH_SCREENSHOTS;
app.setPath('userData', join(fixture,'userdata'));
app.setPath('videos', join(fixture,'videos'));
desktopCapturer.getSources = async () => [];
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(fixture, 'Workbench Demo')] });
const original = ipcMain.handle.bind(ipcMain);
const metadata = require('../package.json');
ipcMain.handle = (channel, handler) => {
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
      assert.ok(width >= 1020, 'desktop layout viewport');
      await evaluate("document.querySelector('.sp-card').click()");
      await waitUntil("document.querySelector('.sp-card').getAttribute('aria-pressed')==='true'");
      await waitUntil("Boolean(document.querySelector('.home__settings .recording-controls__primary:enabled'))");
      await snapshot('01-capture-desk',true);
      await evaluate("document.querySelector('.ope-entry__button').click()");
      await waitUntil("Boolean(document.querySelector('canvas[data-source-time]'))");
      await choose(.4);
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
      const studio = await evaluate("Boolean(document.querySelector('.studio-rail'))");
      const geometry = () => evaluate(`(() => {
        const stage = document.querySelector('.project-preview__stage').getBoundingClientRect();
        const t = document.querySelector('.timeline').getBoundingClientRect();
        const bottom = document.querySelector('.project-preview').getBoundingClientRect().bottom;
        const height=Math.min(stage.height,stage.width*9/16), width=height*16/9;
        return { view:[innerWidth,innerHeight], dpr:devicePixelRatio, mat:[stage.width,stage.height], image:[width,height],
          percent:100*width*height/(innerWidth*innerHeight), timeline:[t.top,t.bottom], bottom,
          editorPageScroll:Math.max(0,document.querySelector('.project-preview').scrollHeight-innerHeight) };
      })()`);
      const wide = await geometry();
      if (studio) {
        assert.deepEqual(wide.view,[1440,900]);
        assert.ok(wide.percent > 36 && wide.timeline[1]<=wide.bottom+1 && wide.editorPageScroll<=1,JSON.stringify(wide));
      }
      const scrolls = "(() => {const lane=document.querySelector('.timeline__scroll');return lane.scrollWidth-lane.clientWidth>2;})()";
      assert.equal(await evaluate(scrolls), false, 'all tracks fit at the default 1× zoom');
      const zoom = (value) => evaluate(`(() => {
        const select=document.querySelector('[aria-label="时间轴缩放"]'); select.value=${JSON.stringify(value)};
        select.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await choose(1.1);
      await zoom('8');
      await waitUntil(scrolls);
      if (studio) {
        await evaluate("document.querySelector('.project-preview__play').click()");
        await waitUntil("Number(document.querySelector('canvas[data-source-time]').dataset.sourceTime)>=2.63");
        assert.equal(await evaluate("document.querySelector('.project-preview__decoder').paused"),false);
        await evaluate("document.querySelector('.project-preview__play').click()");
        const visible = () => evaluate(`(() => {
          const rail = document.querySelector('.timeline__scroll').getBoundingClientRect();
          const head = document.querySelector('.timeline__playhead').getBoundingClientRect();
          return head.left>=rail.left && head.left<=rail.right;
        })()`);
        assert.equal(await visible(),true,'zoomed timeline follows beyond 2.63 seconds');
        await evaluate("document.querySelector('.timeline__scroll').scrollLeft=0");
        await waitUntil("document.querySelector('.timeline__scroll').dataset.following==='false'");
        await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='找回播放头').click()");
        await waitUntil("document.querySelector('.timeline__scroll').dataset.following==='true'");
        assert.equal(await visible(),true);
      } else await choose(2.63);
      await zoom('1');
      await waitUntil(`!(${scrolls})`);
      await choose(.6);
      await snapshot('02-editor-light');
      await choose(5.2);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.bench-bar')).backgroundColor"),first.bg);
      await snapshot('03-editor-dark');
      await choose(10);
      await snapshot('05-editor-plain');
      window.setContentSize(960,600);
      await waitUntil("innerWidth===960 && innerHeight===600");
      if(studio) {
        await evaluate(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='收起属性').click()`);
        await waitUntil("document.querySelector('.project-preview__workspace').dataset.panel==='false'");
      }
      const compact=await geometry();
      if(studio) {
        assert.ok(compact.image[0]>530&&compact.timeline[1]<=compact.bottom+1&&compact.editorPageScroll<=1,JSON.stringify(compact));
        await evaluate("[...document.querySelectorAll('.studio-rail button')].find(b=>b.textContent.trim()==='指针').click()");
        await waitUntil("Boolean(document.querySelector('.project-preview__inspector:not([hidden])'))");
        if(process.env.FOCUSCAST_STUDIO_MARKS==='1'){
          const group="document.querySelector('.timeline__mark[aria-expanded]')";
          await waitUntil(`Boolean(${group})`);
          await evaluate(`${group}.click()`);
          const button="Array.from(document.querySelectorAll('.timeline__mark-chooser button')).find(b=>b.textContent.startsWith('标记 3'))";
          await waitUntil(`Boolean(${button})`);
          await evaluate(`${button}.click()`);
          await waitUntil("Math.abs(Number(document.querySelector('canvas[data-source-time]').dataset.sourceTime)-8.584)<.01");
          assert.equal(await evaluate("document.querySelector('.studio-rail [aria-pressed=true]').textContent.trim()"),'指针');
        }
        await evaluate("[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='收起属性').click()");
      }
      await choose(10);
      await snapshot('04-editor-compact');
      await choose(.6);
      await snapshot('06-compact-light');
      await choose(5.2);
      await snapshot('07-compact-dark');
      if(output) await writeFile(join(output,'layout.json'), JSON.stringify({studio,wide,compact},null,2));
      console.log('WORKBENCH_E2E_PASS', JSON.stringify(first));
      process.exit(0);
    } catch (error) {
      console.error('WORKBENCH_E2E_FAIL', error);
      process.exit(1);
    }
  });
});
require(join(process.cwd(), 'out/main/index.js'));
