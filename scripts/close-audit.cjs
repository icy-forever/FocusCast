/** Synthetic app title-bar close / app.quit regression. Keeps the exact original 3.437→3.537 fixture. */
const { mkdirSync, rmdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');

function installCloseAudit({ app, dialog, dir }) {
  const dialogs = [];
  dialog.showMessageBox = (parent, options) => new Promise((finish) => {
    const value = options ?? parent;
    dialogs.push({ options: value, finish: (response) => finish({ response, checkboxChecked: false }) });
  });
  return async ({ win, out, saveCount, setRejectUpdate, watch, readSlider, focus, key, click, e }) => {
    const target = join(dir,'native-close.json'), tmp = join(dir,'project.json.tmp');
    const initial = out(), report = { initial, steps: [], source: 'synthetic, actual Electron Window.close/app.quit' };
    const stamp = phase => {
      report.steps.push({ phase, disk: out(), destroyed: win.isDestroyed() });
      writeFileSync(target, JSON.stringify(report,null,2)+'\n');
    };
    const wait = async (predicate) => {
      for (let i=0;i<600&&!predicate();i++) await new Promise(r=>setTimeout(r,20));
      assert.ok(predicate(), 'native close decision not reached: '+JSON.stringify(report));
    };
    const returnToEditing = async () => {
      await watch("!document.querySelector('.project-preview__interaction').disabled");
    };
    mkdirSync(tmp);
    await focus();
    await key('ArrowRight');
    await watch("document.body.innerText.includes('重试保存')");
    report.visible=await readSlider();
    assert.equal(report.visible,3.537);
    await click('返回首页');
    await watch("document.body.textContent.includes('未关闭工程')");
    report.homeBlocked=true;
    stamp('blocked-home');
    win.once('closed',()=>stamp('window-closed'));
    app.once('will-quit',()=>stamp('will-quit'));
    app.once('quit',()=>stamp('quit'));

    // Two OS close requests converge into one decision. Cancel re-enables the same editor.
    win.close(); win.close();
    await wait(()=>dialogs.length===1);
    assert.equal(dialogs[0].options.defaultId,0);
    assert.equal(dialogs[0].options.cancelId,0);
    assert.equal(win.isDestroyed(),false);
    stamp('native-close-blocked');
    dialogs[0].finish(0);
    await returnToEditing();
    assert.equal(await readSlider(),report.visible);
    stamp('native-close-canceled');

    // Force the main IPC refusal too. The renderer must retry its newer snapshot instead
    // of accepting the main process's older (possibly clean) in-memory version.
    const beforeUndo = saveCount();
    await click('撤销');
    await watch("Number(document.querySelector('.cursor-studio .editable-number__slider').value)===3.437");
    await wait(()=>saveCount()>beforeUndo);
    setRejectUpdate();
    await focus(); await key('ArrowRight');
    await watch("document.body.innerText.includes('合成写入失败')");
    report.rejectedStillVisible=await readSlider();
    assert.equal(report.rejectedStillVisible,report.visible);

    app.quit(); app.quit();
    await wait(()=>dialogs.length===2);
    stamp('app-quit-blocked');
    dialogs[1].finish(1); // first retry fails: keep both project and process alive
    await wait(()=>dialogs.length===3);
    stamp('retry-still-blocked');
    assert.equal(out(),initial);
    assert.equal(win.isDestroyed(),false);
    rmdirSync(tmp);
    dialogs[2].finish(1);
    // Actual Electron exits after the positive retry; event hooks record what was already on disk.
  };
}

module.exports = { installCloseAudit };
