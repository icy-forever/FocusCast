import type { Style } from '../../domain/model';
import { WALLPAPERS } from '../../render/wallpapers';

interface NumProps { readonly label: string; readonly value: number; readonly min: number; readonly max: number;
  readonly step: number; readonly set: (next: number) => void }
function NumberSetting({ label, value, min, max, step, set }: NumProps) {
  return <label>{label}<input type="number" key={value} min={min} max={max} step={step} defaultValue={value}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    onBlur={(e) => {
      if (Number.isFinite(e.currentTarget.valueAsNumber)) set(Math.max(min, Math.min(max, e.currentTarget.valueAsNumber)));
    }} /></label>;
}
function Flag({ label, value, set }: { readonly label: string; readonly value: boolean; readonly set: (v: boolean) => void }) {
  return <label><input type="checkbox" checked={value} onChange={(e) => set(e.currentTarget.checked)} />{label}</label>;
}

export function StyleControls({ style, change, chooseBackground }: { readonly style: Style; readonly change: (next: Style) => void; readonly chooseBackground: () => void }) {
  const update = (patch: Partial<Style>) => change({ ...style, ...patch });
  const frame = (patch: Partial<Style['frame']>) => update({ frame: { ...style.frame, ...patch } });
  const shadow = (patch: Partial<Style['frame']['shadow']>) => frame({ shadow: { ...style.frame.shadow, ...patch } });
  const follow = (patch: Partial<Style['cameraFollow']>) => update({ cameraFollow: { ...style.cameraFollow, ...patch } });
  const cursor = (patch: Partial<Style['cursor']>) => update({ cursor: { ...style.cursor, ...patch } });
  const click = (patch: Partial<Style['clickEffect']>) => update({ clickEffect: { ...style.clickEffect, ...patch } });
  const spot = (patch: Partial<Style['spotlight']>) => update({ spotlight: { ...style.spotlight, ...patch } });
  const bg = style.background;
  return <details className="timeline__inspector">
    <summary>画面风格与镜头细节</summary>
    <fieldset className="timeline__actions"><legend>背景、留白和边框</legend>
      <label>背景 <select value={bg.type} onChange={(e) => {
        const type = e.currentTarget.value as Style['background']['type'];
        if (type === 'solid') update({ background: { type, color: '#202028' } });
        if (type === 'gradient') update({ background: { type, angle: 145, blur: 0, stops: [{ color: '#251344', pos: 0 }, { color: '#8476ED', pos: 1 }] } });
        if (type === 'wallpaper') update({ background: { type, id: 'aurora', blur: 0 } });
      }}>
        <option value="solid">纯色</option><option value="gradient">渐变</option><option value="wallpaper">壁纸</option>
        {bg.type === 'image' && <option value="image">已保存的图片背景</option>}
      </select></label>
      <button type="button" onClick={chooseBackground}>选择背景图片…</button>
      {bg.type === 'solid' && <label>背景颜色 <input type="color" value={bg.color.slice(0, 7)}
        onChange={(e) => update({ background: { type: 'solid', color: e.currentTarget.value } })} /></label>}
      {bg.type === 'wallpaper' && <label>内置壁纸 <select value={bg.id} onChange={(e) => update({ background: { ...bg, id: e.currentTarget.value } })}>
        {WALLPAPERS.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select></label>}
      {bg.type === 'gradient' && <>
        <NumberSetting label="渐变角度" value={bg.angle} min={0} max={360} step={1} set={(angle) => update({ background: { ...bg, angle } })} />
        {bg.stops.map((stop, i) => <label key={i}>色标 {i + 1} <input type="color" value={stop.color.slice(0, 7)} onChange={(e) => {
          update({ background: { ...bg, stops: bg.stops.map((s, j) => i === j ? { ...s, color: e.currentTarget.value } : s) } });
        }} /></label>)}
      </>}
      {bg.type !== 'solid' && <NumberSetting label="背景模糊 (%)" min={0} max={100} step={5} value={Math.round(bg.blur * 100)}
        set={(n) => update({ background: { ...bg, blur: n / 100 } })} />}
      <NumberSetting label="留白 (%)" min={0} max={25} step={1} value={Math.round(style.frame.padding * 100)} set={(v) => frame({ padding: v / 100 })} />
      <NumberSetting label="圆角 (%)" min={0} max={10} step={1} value={Math.round(style.frame.cornerRadius * 100)} set={(v) => frame({ cornerRadius: v / 100 })} />
      <NumberSetting label="阴影模糊 (%)" min={0} max={20} step={1} value={Math.round(style.frame.shadow.blur * 100)} set={(v) => shadow({ blur: v / 100 })} />
      <NumberSetting label="阴影不透明度 (%)" min={0} max={100} step={1} value={Math.round(style.frame.shadow.opacity * 100)} set={(v) => shadow({ opacity: v / 100 })} />
    </fieldset>
    <fieldset className="timeline__actions"><legend>运镜</legend>
      <Flag label="竖屏填满" value={style.cameraFollow.portraitFill} set={(portraitFill) => follow({ portraitFill })} />
      <NumberSetting label="跟随死区 (%)" min={0} max={90} step={1} value={Math.round(style.cameraFollow.deadZone * 100)} set={(v) => follow({ deadZone: v / 100 })} />
      {style.cameraFollow.speed === 'custom' && <>
        <NumberSetting label="弹簧刚度" min={1} max={1000} step={1} value={style.cameraFollow.custom.stiffness}
          set={(stiffness) => follow({ custom: { ...style.cameraFollow.custom, stiffness } })} />
        <NumberSetting label="弹簧阻尼" min={1} max={200} step={1} value={style.cameraFollow.custom.damping}
          set={(damping) => follow({ custom: { ...style.cameraFollow.custom, damping } })} />
      </>}
      <NumberSetting label="自动倍率" min={1.1} max={5} step={0.1} value={style.autoZoom.defaultScale}
        set={(defaultScale) => update({ autoZoom: { ...style.autoZoom, defaultScale } })} />
      <NumberSetting label="点击合并间隔（秒）" min={0.5} max={10} step={0.1} value={style.autoZoom.mergeGap}
        set={(mergeGap) => update({ autoZoom: { ...style.autoZoom, mergeGap } })} />
      <NumberSetting label="自动缩放提前量（秒）" min={0} max={10} step={.1} value={style.autoZoom.preRoll}
        set={(preRoll) => update({ autoZoom: { ...style.autoZoom, preRoll } })} />
      <NumberSetting label="自动缩放保留（秒）" min={0} max={10} step={.1} value={style.autoZoom.postRoll}
        set={(postRoll) => update({ autoZoom: { ...style.autoZoom, postRoll } })} />
      <NumberSetting label="默认进入（秒）" min={.1} max={2} step={.1} value={style.autoZoom.enter}
        set={(enter) => update({ autoZoom: { ...style.autoZoom, enter } })} />
      <NumberSetting label="默认退出（秒）" min={.1} max={2} step={.1} value={style.autoZoom.exit}
        set={(exit) => update({ autoZoom: { ...style.autoZoom, exit } })} />
      <label>默认缓动 <select value={style.autoZoom.easing} onChange={(e) => update({ autoZoom: { ...style.autoZoom,
        easing: e.currentTarget.value as Style['autoZoom']['easing'] } })}>
        <option value="linear">线性</option><option value="easeInOut">缓入缓出</option>
        <option value="easeOut">缓出</option><option value="spring">平滑弹性</option>
      </select></label>
      <Flag label="镜头运动模糊" value={style.motionBlur.enabled} set={(enabled) => update({ motionBlur: { ...style.motionBlur, enabled } })} />
      <NumberSetting label="模糊强度 (%)" min={0} max={100} step={1} value={Math.round(style.motionBlur.intensity * 100)}
        set={(v) => update({ motionBlur: { ...style.motionBlur, intensity: v / 100 } })} />
    </fieldset>
    <fieldset className="timeline__actions"><legend>光标、点击和聚光灯</legend>
      <Flag label="隐藏光标" value={style.cursor.hidden} set={(hidden) => cursor({ hidden })} />
      <label>光标皮肤 <select value={style.cursor.style} onChange={(e) => cursor({ style: e.currentTarget.value as Style['cursor']['style'] })}>
        <option value="system">系统样式</option><option value="macos">macOS 风格</option><option value="windows">Windows 风格</option><option value="dot">圆点</option>
      </select></label>
      <NumberSetting label="光标大小" min={0.5} max={4} step={0.1} value={style.cursor.size} set={(size) => cursor({ size })} />
      <NumberSetting label="光标平滑" min={0} max={100} step={1} value={style.cursor.smoothing} set={(smoothing) => cursor({ smoothing })} />
      <Flag label="闲置隐藏" value={style.cursor.idleHide.enabled} set={(enabled) => cursor({ idleHide: { ...style.cursor.idleHide, enabled } })} />
      <label>点击效果 <select value={style.clickEffect.style} onChange={(e) => click({ style: e.currentTarget.value as Style['clickEffect']['style'] })}>
        <option value="none">无</option><option value="ripple">波纹</option><option value="solid">实心高亮</option>
      </select></label>
      <label>左键颜色 <input type="color" value={style.clickEffect.leftColor.slice(0, 7)} onChange={(e) => click({ leftColor: e.currentTarget.value })} /></label>
      <label>右键颜色 <input type="color" value={style.clickEffect.rightColor.slice(0, 7)} onChange={(e) => click({ rightColor: e.currentTarget.value })} /></label>
      <Flag label="点击音效" value={style.clickEffect.sound.enabled} set={(enabled) => click({ sound: { ...style.clickEffect.sound, enabled } })} />
      {style.clickEffect.sound.enabled && <label>声音 <select value={style.clickEffect.sound.id} onChange={(e) => click({
        sound: { ...style.clickEffect.sound, id: e.currentTarget.value as Style['clickEffect']['sound']['id'] },
      })}><option value="soft">柔和</option><option value="tap">轻点</option><option value="mech">机械</option></select></label>}
      <Flag label="聚光灯" value={style.spotlight.enabled} set={(enabled) => spot({ enabled })} />
      {style.spotlight.enabled && <>
        <label>聚光灯范围 <select value={style.spotlight.scope} onChange={(e) => spot({ scope: e.currentTarget.value === 'always' ? 'always' : 'zoomOnly' })}>
          <option value="zoomOnly">仅缩放段</option><option value="always">全程</option>
        </select></label>
        <NumberSetting label="光圈半径 (%)" min={5} max={40} step={1} value={Math.round(style.spotlight.radius * 100)} set={(v) => spot({ radius: v / 100 })} />
        <NumberSetting label="遮罩深度 (%)" min={0} max={90} step={1} value={Math.round(style.spotlight.opacity * 100)} set={(v) => spot({ opacity: v / 100 })} />
        <NumberSetting label="边缘羽化 (%)" min={0} max={100} step={1} value={Math.round(style.spotlight.feather * 100)} set={(v) => spot({ feather: v / 100 })} />
      </>}
    </fieldset>
  </details>;
}
