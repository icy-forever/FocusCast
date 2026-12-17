// Only called by the synthetic recorder smoke. All edits, media preview and export use the built app.
const assert=require('node:assert/strict');
const {readFile,writeFile}=require('node:fs/promises');
const {join}=require('node:path');

async function exerciseNightChain({contents,root,folder,screenshotRoot,ready,press,screenshot,saved}) {
  const evaluate=(program)=>contents.executeJavaScript(program,true);
  const step=(query,label)=>press(contents,query,label);
  const find=(name)=>`[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
  const defaultSize=saved.style.cursor.size;
  const disk=()=>readFile(join(folder,'project.json'),'utf8').then(JSON.parse);
  const seek=async(t)=>{
    await evaluate(`(()=>{const field=document.querySelector(".project-preview__seek input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,String(${t}));
      field.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await ready(`Math.abs(+document.querySelector("canvas[data-source-time]").dataset.sourceTime-${t})<.006`);
  };
  const choose=(selector,nativeType,value)=>evaluate(`(()=>{const field=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(${nativeType}.prototype,"value").set.call(field,${JSON.stringify(value)});
    field.dispatchEvent(new Event("${nativeType==='HTMLSelectElement'?'change':'input'}",{bubbles:true}));})()`);

  assert.equal(await evaluate('document.querySelector("h1")?.textContent.includes("合成录制验收")'),true);
  await step('.studio-rail button','指针');
  await ready("!!document.querySelector('.cursor-studio[data-live-look=true]')");
  await step('.timeline__mark[aria-expanded]');
  await ready("!!document.querySelector('.timeline__mark-chooser')");
  const dense=await evaluate("[...document.querySelectorAll('.timeline__mark-chooser button')].map(b=>b.textContent.trim())");
  assert.deepEqual(dense.slice(0,3).map(s=>s.split(' · ')[0]), saved.manualMarkers.slice(2).map(mark=>mark.label));
  await screenshot(contents,'night-dense-markers');
  await step('.timeline__mark-chooser button',dense[1]);
  await ready('Math.abs(+document.querySelector("canvas[data-source-time]").dataset.sourceTime-8.584)<.006');
  assert.equal(await evaluate("document.querySelector('.studio-rail [aria-pressed=true]').textContent.trim()"),'指针');
  await step('.timeline__mark[aria-label^='+JSON.stringify(saved.manualMarkers[0].label)+']');
  await ready('Math.abs(+document.querySelector("canvas[data-source-time]").dataset.sourceTime-.328)<.006');

  await step('.studio-rail button','镜头');
  await step('.timeline__commands button','添加缩放');
  await ready('!!document.querySelector(".timeline__item[data-origin=manual]")');
  await choose('fieldset.timeline__inspector select[aria-label="焦点"], fieldset.timeline__inspector label:nth-of-type(2) select',
    'HTMLSelectElement','fixed');
  await step('button','在预览中设定焦点');
  await ready("document.querySelector('.project-preview__stage canvas').dataset.pick==='true'");
  const xy=await evaluate(`(()=>{const r=document.querySelector('.project-preview__stage canvas').getBoundingClientRect();
    return [Math.round(r.left + r.width*.61), Math.round(r.top + r.height*.46)]})()`);
  contents.sendInputEvent({type:'mouseDown',button:'left',x:xy[0],y:xy[1],clickCount:1});
  contents.sendInputEvent({type:'mouseUp',button:'left',x:xy[0],y:xy[1],clickCount:1});
  await ready("document.querySelector('.project-preview__stage canvas').dataset.pick==='false'");
  await seek(.72);
  await step('.timeline__commands button','在播放头分割视频');
  await ready("document.querySelectorAll('.timeline__clip').length>=2");

  await step('.studio-rail button','指针');
  await ready("!!document.querySelector('.cursor-studio[data-live-look=true]')");
  await step('.cursor-studio__skins button','落针');
  const pointer=await evaluate(`(()=>{const p=document.querySelector('.cursor-studio .editable-number__slider');
    p.focus(); const v=+p.value;p.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}));
    return v;})()`);
  assert.equal(pointer,defaultSize);
  await ready(`+document.querySelector(".cursor-studio .editable-number__slider").value>${defaultSize}`);
  await step('.studio-header-actions button','撤销');
  await ready(`+document.querySelector(".cursor-studio .editable-number__slider").value===${defaultSize}`);
  await step('.studio-header-actions button','重做');
  await ready(`+document.querySelector(".cursor-studio .editable-number__slider").value>${defaultSize}`);
  await screenshot(contents,'night-pointer-workbench');
  await step('.studio-header-actions button','返回首页');
  await ready("!!document.querySelector('[data-recorder-dock]')");
  const committed=await disk();
  assert.ok(committed.style.cursor.size>defaultSize && committed.style.cursor.style==='dart');
  assert.deepEqual(committed.manualMarkers,saved.manualMarkers);
  assert.ok(committed.videoSplits.length>0);
  assert.ok(Math.abs(committed.zoomSegments[0].focus.x-.5)>.025, JSON.stringify(committed.zoomSegments));
  await step('.ope-entry__button');
  await ready("!!document.querySelector('canvas[data-source-time]')");
  await step('.studio-rail button','指针');
  await ready(`+document.querySelector('.cursor-studio .editable-number__slider').value===${committed.style.cursor.size}`);
  await seek(3.279);
  await step('.timeline__commands button','修剪');
  await step('.timeline__range-tools button','修剪结尾');
  await ready("Math.abs(+document.querySelector('.project-preview__seek input').max-3.279)<.006");
  const edgeSelector='.timeline__mark[aria-label^='+JSON.stringify(saved.manualMarkers[1].label)+']';
  await step(edgeSelector);
  await ready('Math.abs(+document.querySelector("canvas[data-source-time]").dataset.sourceTime-3.035)<.006');
  const anchorError = await evaluate(`(() => {
    const mark=document.querySelector(${JSON.stringify(edgeSelector)});
    const flag=mark.getBoundingClientRect();
    const head=document.querySelector('.timeline__playhead').getBoundingClientRect();
    if(mark.dataset.edge!=='right')throw Error('Edge label did not flip');
    return Math.abs(flag.left+flag.width/2-head.left);
  })()`);
  assert.ok(anchorError<=1, 'end mark/playhead position: '+anchorError+' CSS px');
  await screenshot(contents,'night-edge-marker');
  await seek(.85);
  if(!await evaluate("document.querySelector('.timeline__range-sheet').open")) await step('.timeline__commands button','修剪');
  await step('.timeline__range-tools button','修剪结尾');
  await ready("+document.querySelector('.project-preview__seek input').max < 1.0");
  await step('.studio-header-export');
  await ready("document.querySelector('.export-panel').open");
  await choose('.export-panel select:not([aria-label])','HTMLSelectElement','720');
  await step('.export-panel__save');
  await ready("document.querySelector('.export-panel').innerText.includes('已导出 Dotcue.mp4')",
    '等待实际 FFmpeg MP4');
  await choose('.export-panel [aria-label="导出格式"]','HTMLSelectElement','gif');
  await choose('.export-panel input[type="number"]','HTMLInputElement','320');
  await step('.export-panel__save');
  await ready("document.querySelector('.export-panel').innerText.includes('已导出 Dotcue.gif')",
    '等待实际 FFmpeg GIF');
  await screenshot(contents,'night-exported');
  const evidence={recordedProject:true,denseClick:8.584,toolRetained:true,focus:committed.zoomSegments[0].focus,
    nearEndAnchorErrorCssPx:anchorError,originalSize:defaultSize,savedSize:committed.style.cursor.size,manualMarkers:committed.manualMarkers.length,
    style:committed.style.cursor.style,exported:['Dotcue.mp4','Dotcue.gif'],seconds:.85};
  await writeFile(join(root,'night-chain.json'), JSON.stringify(evidence,null,2)+'\n');
  if (screenshotRoot) await writeFile(join(screenshotRoot,'night-chain.json'),JSON.stringify(evidence,null,2)+'\n');
}

module.exports = { exerciseNightChain };
