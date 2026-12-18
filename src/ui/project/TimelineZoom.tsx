import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

const FACTORS = [1,2,4,8,16,32,64,128,256,512,1024] as const;

export function StudioGlyph({ name }: { name: 'play' | 'pause' | 'full' | 'chevron' | 'scissors' | 'minus' | 'plus' }) {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name==='play' ? <path d="m5 3 8 5-8 5Z" fill="currentColor" stroke="none" />
      : name==='pause' ? <path d="M5.5 3.5v9m5-9v9" strokeWidth="2" />
      : name==='full' ? <path d="M2.2 6.3V2.2h4.1m3.4 0h4.1v4.1m0 3.4v4.1H9.7m-3.4 0H2.2V9.7" />
      : name==='chevron' ? <path d="m4.5 6.1 3.5 3.5 3.5-3.5" />
      : name==='scissors' ? <><circle cx="4" cy="4.1" r="2.25" /><circle cx="4" cy="11.9" r="2.25" /><path d="m5.8 5.6 8 7.7m-8-2.9 8-7.7" /></>
      : <path d={name==='plus' ? 'M3.8 8h8.4M8 3.8v8.4' : 'M3.8 8h8.4'} />}
  </svg>;
}

/** Native top layer; the compact grid opens above the dock, clear of the placed inspector. */
export function TimelineZoom({ zoom, onChange }: { zoom: number; onChange: (factor: number) => void }) {
  const key = useId();
  const menu = useRef<HTMLDivElement>(null), anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const index = Math.max(0, FACTORS.findIndex((value) => value===zoom));
  function place() {
    const a=anchor.current, m=menu.current;
    if (!a || !m) return;
    const box=a.getBoundingClientRect();
    const aside=document.querySelector('.project-preview__inspector:not([hidden])')?.getBoundingClientRect();
    const edge=aside && aside.width>0 ? aside.left-10 : innerWidth-12;
    const w=209;
    m.style.left=`${Math.max(10,Math.min(box.right-w,edge-w))}px`;
    m.style.bottom=`${Math.max(8,innerHeight-box.top+7)}px`;
  }
  useEffect(() => {
    if(!open) return;
    const callbacks = new ResizeObserver(place);
    if(anchor.current) callbacks.observe(anchor.current);
    const inspector=document.querySelector('.project-preview__inspector');
    if(inspector) callbacks.observe(inspector);
    window.addEventListener('resize',place);
    return () => { callbacks.disconnect(); window.removeEventListener('resize',place); };
  }, [open]);
  function dismiss(focus: boolean) {
    if(menu.current?.matches(':popover-open')) menu.current.hidePopover();
    setOpen(false);
    if(focus) anchor.current?.focus({preventScroll:true});
  }
  function onMenuKey(e: KeyboardEvent) {
    const n=FACTORS.length;
    const step: Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowDown:3,ArrowUp:-3};
    let next: number | undefined;
    if(e.key==='Escape') { e.preventDefault(); e.stopPropagation(); dismiss(true); return; }
    if(e.key==='Tab') { dismiss(false); return; }
    if(e.key==='Home') next=0;
    else if(e.key==='End') next=n-1;
    else if(step[e.key]!==undefined) next=(active+step[e.key]!+n)%n;
    if(next===undefined) return;
    e.preventDefault(); e.stopPropagation();
    setActive(next);
    menu.current?.querySelectorAll('button')[next]?.focus({preventScroll:true});
  }
  const change = (i: number) => { const value=FACTORS[i]; if(value!==undefined) onChange(value); };
  return <div className="timeline__zoom">
    <span className="timeline__zoom-label">时间轴缩放</span>
    <button className="timeline__zoom-nudge" type="button" aria-label="缩小时间轴" disabled={index===0} onClick={()=>change(index-1)}><StudioGlyph name="minus" /></button>
    <input className="timeline__zoom-range" type="range" min={0} max={10} value={index}
      aria-label="时间轴倍率滑杆" aria-valuetext={zoom+' 倍'} onChange={(e)=>change(e.currentTarget.valueAsNumber)} />
    <button className="timeline__zoom-nudge" type="button" aria-label="放大时间轴" disabled={index===10} onClick={()=>change(index+1)}><StudioGlyph name="plus" /></button>
    <button className="timeline__factor" type="button" aria-label="时间轴缩放" aria-haspopup="menu" aria-expanded={open}
      aria-controls={key} ref={anchor} onClick={() => {
        if(open) { dismiss(true); return; }
        const m=menu.current;
        if(!m) return;
        place(); m.showPopover(); setActive(index); setOpen(true);
        m.querySelectorAll('button')[index]?.focus({preventScroll:true});
      }}>{zoom}×<StudioGlyph name="chevron" /></button>
    <div className="timeline__factor-menu" id={key} ref={menu} popover="auto" role="menu" aria-label="选择时间轴倍率"
      onToggle={() => setOpen(Boolean(menu.current?.matches(':popover-open')))} onKeyDown={onMenuKey}>
      {FACTORS.map((value,i) => <button type="button" key={value} data-factor={value} role="menuitemradio"
        aria-checked={zoom===value} tabIndex={active===i?0:-1} onFocus={()=>setActive(i)} onClick={()=>{change(i); dismiss(true);}}>{value}×</button>)}
    </div>
  </div>;
}
