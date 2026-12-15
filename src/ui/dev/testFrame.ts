/**
 * Synthetic images for the compositor harness, drawn with Canvas2D:
 *   - a "screen" frame with UI-like chrome, fine text at many sizes, 1/2/4-px checkerboards, line
 *     patterns, a Siemens star, gray and hue ramps and labeled corners — the things that reveal
 *     resampling blur, shimmer, ringing, banding and crop/orientation mistakes;
 *   - a "photo" for image backgrounds.
 * Content scales with the frame height (1440 px = 1×), like a screen at a higher DPI setting.
 */

function canvas2d(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Canvas2D is unavailable');
  return [canvas, ctx];
}

const UI_FONT = '"Segoe UI", system-ui, sans-serif';
const MONO_FONT = '"Cascadia Code", Consolas, monospace';
const SAMPLE = 'The quick brown fox jumps over the lazy dog 0123456789 — 中文文本清晰度测试 ilI1| O0';

function checker(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, cell: number): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = '#000000';
  for (let j = 0; j < size / cell; j++) {
    for (let i = 0; i < size / cell; i++) {
      if ((i + j) % 2 === 0) ctx.fillRect(x + i * cell, y + j * cell, cell, cell);
    }
  }
}

export function createTestFrame(width: number, height: number): HTMLCanvasElement {
  const [canvas, ctx] = canvas2d(width, height);
  const k = height / 1440;
  const px = (v: number) => Math.round(v * k);
  ctx.textBaseline = 'top';

  // Window chrome.
  ctx.fillStyle = '#F6F7F9';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#E6E8EC';
  ctx.fillRect(0, 0, width, px(56));
  ctx.fillStyle = '#30333A';
  ctx.font = `600 ${px(15)}px ${UI_FONT}`;
  ctx.fillText(`FocusCast compositor test frame — ${width}×${height}`, px(300), px(19));

  // Sidebar.
  ctx.fillStyle = '#1F2128';
  ctx.fillRect(0, px(56), px(280), height - px(56));
  ctx.font = `${px(13)}px ${UI_FONT}`;
  ['Explorer', 'Search', 'Source Control', 'Run and Debug', 'Extensions', 'Settings', 'Accounts'].forEach((label, i) => {
    ctx.fillStyle = i === 1 ? '#3A3F4B' : 'transparent';
    ctx.fillRect(px(12), px(80 + i * 36), px(256), px(30));
    ctx.fillStyle = '#D0D3DA';
    ctx.fillText(label, px(28), px(87 + i * 36));
  });

  // Text at many sizes.
  let y = px(90);
  ctx.fillStyle = '#16181D';
  for (const size of [9, 10, 11, 12, 13, 14, 16, 20, 28]) {
    ctx.font = `${px(size)}px ${UI_FONT}`;
    ctx.fillText(`${size}px  ${SAMPLE}`, px(320), y);
    y += px(size * 1.6 + 6);
  }

  // Code block.
  const codeY = y + px(12);
  ctx.fillStyle = '#1E1E1E';
  ctx.fillRect(px(320), codeY, px(900), px(250));
  ctx.font = `${px(13)}px ${MONO_FONT}`;
  const code: Array<[string, string]> = [
    ['#C586C0', 'export function sceneTransform(v: Viewport, layout: Layout) {'],
    ['#9CDCFE', '  const r = layout.contentRect;  // Content_Rect in canvas px'],
    ['#DCDCAA', '  const px = r.x + v.cx * r.w;'],
    ['#DCDCAA', '  const py = r.y + v.cy * r.h;'],
    ['#4EC9B0', '  return { scale: s, tx: W / 2 - px * s, ty: H / 2 - py * s };'],
    ['#D4D4D4', '}'],
    ['#6A9955', '// 1 px hairlines: ||||| ::::: ..... ‖‖‖ ═══'],
  ];
  code.forEach(([c, line], i) => {
    ctx.fillStyle = c;
    ctx.fillText(line, px(340), codeY + px(16 + i * 30));
  });

  // Checkerboards (1, 2, 4 px cells are physical pixels, not scaled).
  const cbY = codeY + px(280);
  ctx.font = `${px(12)}px ${UI_FONT}`;
  [1, 2, 4].forEach((cell, i) => {
    const x = px(320) + i * px(230);
    checker(ctx, x, cbY, px(200) - (px(200) % (cell * 2)), cell);
    ctx.fillStyle = '#16181D';
    ctx.fillText(`${cell}px checker`, x, cbY + px(208));
  });

  // Line pairs.
  const lpX = px(1040);
  for (let i = 0; i < px(200); i += 2) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(lpX + i, cbY, 1, px(95));
    ctx.fillRect(lpX, cbY + px(105) + i / 2, px(200), i % 4 === 0 ? 1 : 0);
  }

  // Siemens star.
  const sx = px(1650);
  const sy = px(330);
  const sr = px(200);
  ctx.fillStyle = '#000000';
  for (let i = 0; i < 72; i += 2) {
    const a0 = (i / 72) * Math.PI * 2;
    const a1 = ((i + 1) / 72) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.arc(sx, sy, sr, a0, a1);
    ctx.closePath();
    ctx.fill();
  }

  // Ramps: 8-bit gray (banding check) and hue.
  const rampY = px(600);
  const rampX = px(1350);
  const rampW = px(1024);
  const gray = ctx.createLinearGradient(rampX, 0, rampX + rampW, 0);
  gray.addColorStop(0, '#000000');
  gray.addColorStop(1, '#FFFFFF');
  ctx.fillStyle = gray;
  ctx.fillRect(rampX, rampY, rampW, px(40));
  const hue = ctx.createLinearGradient(rampX, 0, rampX + rampW, 0);
  ['#FF0000', '#FFFF00', '#00FF00', '#00FFFF', '#0000FF', '#FF00FF', '#FF0000'].forEach((c, i, all) =>
    hue.addColorStop(i / (all.length - 1), c),
  );
  ctx.fillStyle = hue;
  ctx.fillRect(rampX, rampY + px(50), rampW, px(40));

  // Card with a button, small icons and a dark-mode panel.
  const cardY = px(760);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(rampX, cardY, rampW, px(300));
  ctx.strokeStyle = '#D9DCE2';
  ctx.lineWidth = 1;
  ctx.strokeRect(rampX + 0.5, cardY + 0.5, rampW - 1, px(300) - 1);
  ctx.fillStyle = '#16181D';
  ctx.font = `600 ${px(20)}px ${UI_FONT}`;
  ctx.fillText('Settings · 设置', rampX + px(24), cardY + px(24));
  ctx.font = `${px(13)}px ${UI_FONT}`;
  ctx.fillStyle = '#5A5F6B';
  ctx.fillText('Small secondary text should stay legible when minified and crisp when zoomed.', rampX + px(24), cardY + px(62));
  ctx.fillStyle = '#7C5CFF';
  ctx.fillRect(rampX + px(24), cardY + px(100), px(140), px(36));
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('Primary', rampX + px(68), cardY + px(110));
  ctx.fillStyle = '#121218';
  ctx.fillRect(rampX + px(24), cardY + px(160), rampW - px(48), px(110));
  ctx.fillStyle = '#A1A1AA';
  ctx.fillText('Dark panel: #121218 on the card, edges must not bleed.', rampX + px(44), cardY + px(180));

  // Corner markers and a 1 px border: orientation and crop check.
  const marks: Array<[string, string, number, number]> = [
    ['TL', '#E5484D', 0, 0],
    ['TR', '#30A46C', 1, 0],
    ['BL', '#3E63DD', 0, 1],
    ['BR', '#F76B15', 1, 1],
  ];
  const m = px(110);
  ctx.font = `700 ${px(28)}px ${UI_FONT}`;
  for (const [label, c, fx, fy] of marks) {
    const x = fx === 0 ? 0 : width - m;
    const yy = fy === 0 ? 0 : height - m;
    ctx.fillStyle = c;
    ctx.fillRect(x, yy, m, m);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(label, x + px(30), yy + px(38));
  }
  ctx.strokeStyle = '#FF00FF';
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

  // Grid labels every 256 source px along the bottom.
  ctx.font = `${px(11)}px ${MONO_FONT}`;
  ctx.fillStyle = '#16181D';
  for (let x = 256; x < width - m; x += 256) {
    ctx.fillRect(x, height - px(40), 1, px(40));
    ctx.fillText(String(x), x + 4, height - px(36));
  }
  return canvas;
}

/** A landscape "photo" for image backgrounds. */
export function createTestPhoto(width = 2400, height = 1600): HTMLCanvasElement {
  const [canvas, ctx] = canvas2d(width, height);
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#1D3B6E');
  sky.addColorStop(0.55, '#E9A178');
  sky.addColorStop(1, '#2B1E3A');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const sun = ctx.createRadialGradient(width * 0.68, height * 0.5, 0, width * 0.68, height * 0.5, height * 0.3);
  sun.addColorStop(0, '#FFF4D6');
  sun.addColorStop(0.15, '#FFD9A0');
  sun.addColorStop(1, 'rgba(255, 200, 150, 0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, width, height);
  const ridges: Array<[string, number, number]> = [
    ['#4A3557', 0.62, 0.12],
    ['#33243F', 0.72, 0.1],
    ['#1C1426', 0.84, 0.08],
  ];
  ridges.forEach(([c, base, amp], r) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x <= width; x += 8) {
      const t = x / width;
      const yv = base + amp * (Math.sin(t * 7 + r * 2) * 0.5 + Math.sin(t * 17 + r) * 0.25 + Math.sin(t * 41) * 0.08);
      ctx.lineTo(x, yv * height);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fill();
  });
  return canvas;
}
