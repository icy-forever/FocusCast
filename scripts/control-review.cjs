/** Same Electron source, time, viewport and fixture for Design v2 before/after. */
const assert=require('node:assert/strict');
const {writeFile}=require('node:fs/promises');
const {join}=require('node:path');

async function reviewControls({win,output,evaluate,waitUntil,choose,snapshot}) {
  const after=process.env.FC_AUDIT_CONTROL_REFERENCE!=='1';
  const info=[];
  for(const [w,h] of [[1440,900],[960,600]]) {
    win.setContentSize(w,h);
    await waitUntil(`innerWidth===${w}&&innerHeight===${h}`);
    await choose(5.2);
    await evaluate(`(()=>{const b=[...document.querySelectorAll('.studio-rail button')].find(b=>b.textContent.trim()==='指针');
      if(b.getAttribute('aria-pressed')!=='true') b.click();
      const section=[...document.querySelectorAll('.cursor-studio__reveal')].find(x=>x.querySelector('summary').textContent.includes('颜色'));
      section.open=true;
      document.querySelector('.studio-inspector__body').scrollTop=0;
    })()`);
    await waitUntil("document.querySelector('.cursor-studio__skins button[aria-pressed=true]')?.textContent.trim()==='取景环'");
    await snapshot('controls-skins-'+w);
    await evaluate(`document.querySelector('.cursor-studio__color').scrollIntoView({block:'start'})`);
    await evaluate('document.activeElement?.blur()');
    await snapshot('controls-values-'+w);
    const row=await evaluate(`(()=>{
      const shape=(s)=>{const n=document.querySelector(s),c=getComputedStyle(n),r=n.getBoundingClientRect();
        return {size:c.fontSize,weight:c.fontWeight,fill:c.backgroundColor,edge:c.borderBottomStyle,
          height:r.height, text:n.textContent.trim()||n.value||null};};
      const skin=[...document.querySelectorAll('.cursor-studio__skins button')].find(x=>x.textContent.trim()==='经典箭头');
      const rr=document.createRange();rr.selectNodeContents(skin.querySelector('span'));
      const rangeLines=[...rr.getClientRects()].length;
      return {width:innerWidth,dpr:devicePixelRatio,skinLines:rangeLines,shadow:shape('[data-field=shadow] .editable-number__label'),
        value:shape('[data-field=shadow] .editable-number__value'),hex:shape('.cursor-studio__color input'),
        hotspot:shape('[data-field=hot-x] .editable-number__value'),time:shape('.project-preview__time'),
        trim:shape('.timeline__range-toggle'),zoom:shape('[aria-label="时间轴缩放"]')};
    })()`);
    info.push(row);
    if(!after) continue;
    assert.equal(row.skinLines,1);
    assert.equal(row.value.edge,'dashed');
    assert.equal(row.hex.edge,'dashed');
    assert.equal(row.shadow.weight,'400');
    assert.match(row.hotspot.text,/[-−]0.25/);
    await evaluate("document.querySelector('[data-field=shadow] .editable-number__value').click()");
    await waitUntil("document.activeElement?.getAttribute('aria-label')==='阴影精确值'");
    await snapshot('controls-focus-'+w);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
    await evaluate("document.querySelector('.cursor-studio__swatch').click()");
    await waitUntil("document.querySelectorAll('.cursor-studio__palette button').length===10");
    await evaluate("document.querySelector('.cursor-studio__palette [aria-label=\"#79BDD1\"]').click()");
    await waitUntil("document.querySelector('.cursor-studio__color input').value==='#79BDD1'");
    await evaluate("Array.from(document.querySelectorAll('.studio-header-actions button')).find(b=>b.textContent==='撤销').click()");
    await waitUntil("document.querySelector('.cursor-studio__color input').value==='#FF6838'");
    await evaluate("document.querySelector('[aria-label=\"时间轴缩放\"]').click()");
    await waitUntil('Boolean(document.querySelector(".timeline__factor-menu:popover-open"))');
    const menu=await evaluate(`(()=>{const m=document.querySelector('.timeline__factor-menu'),b=m.getBoundingClientRect();
      const a=document.querySelector('.project-preview__inspector').getBoundingClientRect();
      return {buttons:m.querySelectorAll('[role=menuitemradio]').length,outsideInspector:b.right<=a.left,inside:b.left>=0&&b.top>=0};})()`);
    assert.deepEqual(menu,{buttons:11,outsideInspector:true,inside:true});
    await snapshot('controls-menu-'+w);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}))`);
    assert.equal(await evaluate("document.activeElement.getAttribute('data-factor')"),'1024');
    await evaluate("document.activeElement.click()");
    await waitUntil("document.querySelector('.timeline__factor').textContent.trim()==='1024×'");
    await evaluate("document.querySelector('[aria-label=\"时间轴缩放\"]').click()");
    await evaluate("document.querySelector('[data-factor=\"1\"]').click()");
    await waitUntil("document.querySelector('.timeline__factor').textContent.trim()==='1×'");
    const follow="document.querySelector('.timeline__follow')";
    assert.equal(await evaluate(`${follow}.getAttribute('role')`),'switch');
    await waitUntil(`${follow}.getAttribute('aria-checked')==='true'`);
    await evaluate(`${follow}.click()`);
    await waitUntil(`${follow}.getAttribute('aria-checked')==='false'`);
    await evaluate(`${follow}.click()`);
    await waitUntil(`${follow}.getAttribute('aria-checked')==='true'`);
    row.verified={swatchAndUndo:true,exactInputAndEsc:true,allZoomBands:true,keyboardLastBand:true,menuAvoidsInspector:true,followSwitch:true};
  }
  if(output)await writeFile(join(output,'controls-metrics.json'),JSON.stringify({after,info},null,2)+'\n');
}

module.exports={reviewControls};
