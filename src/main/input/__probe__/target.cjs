// Developer probe fixture (not part of the app): an Electron window with one zone per cursor
// shape and a text area, used by hook.probe.test.ts as a safe target for synthetic input.
// Run with the repo's electron.exe, spawned with a Node IPC channel: Electron's main process
// does not read piped stdin on Windows, so commands and replies go through process.send.
'use strict';
const { app, BrowserWindow, screen } = require('electron');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

app.setName('focuscast-input-probe');
app.setPath('userData', join(tmpdir(), 'focuscast-input-probe'));

const ZONES = ['arrow', 'ibeam', 'hand', 'resize', 'wait'];
const CSS_CURSOR = { arrow: 'default', ibeam: 'text', hand: 'pointer', resize: 'ew-resize', wait: 'wait' };
const ZONE_HEIGHT = 0.4; // fraction of the content height
const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;overflow:hidden;font:14px sans-serif;background:#1b1b22;color:#ccc}
#zones{display:flex;height:${ZONE_HEIGHT * 100}%}
#zones div{flex:1;display:flex;align-items:center;justify-content:center;border:1px solid #333;box-sizing:border-box}
textarea{display:block;width:100%;height:${(1 - ZONE_HEIGHT) * 100}%;box-sizing:border-box;margin:0;border:0;background:#111;color:#ccc;resize:none}
</style></head><body><div id="zones">${ZONES.map((z) => `<div style="cursor:${CSS_CURSOR[z]}">${z}</div>`).join('')}</div>
<textarea spellcheck="false">${lines}</textarea></body></html>`;

let win;

function send(message) {
  process.send?.(message);
}

function describeWindow() {
  const contentDip = win.getContentBounds();
  const contentPhysical = screen.dipToScreenRect(win, contentDip);
  const display = screen.getDisplayMatching(contentDip);
  const primary = screen.getPrimaryDisplay();
  const scale = contentPhysical.width / contentDip.width;
  const zone = (i) => ({
    x: Math.round(contentPhysical.x + ((i * contentDip.width) / ZONES.length) * scale),
    y: contentPhysical.y,
    width: Math.round((contentDip.width / ZONES.length) * scale),
    height: Math.round(contentDip.height * ZONE_HEIGHT * scale),
  });
  const textTop = contentPhysical.y + Math.round(contentDip.height * ZONE_HEIGHT * scale);
  return {
    hwnd: win.getNativeWindowHandle().readBigUInt64LE(0).toString(),
    contentDip,
    contentPhysical,
    scaleFactor: display.scaleFactor,
    primary: {
      boundsDip: primary.bounds,
      boundsPhysical: screen.dipToScreenRect(null, primary.bounds),
      scaleFactor: primary.scaleFactor,
    },
    zones: Object.fromEntries(ZONES.map((name, i) => [name, zone(i)])),
    text: { x: contentPhysical.x, y: textTop, width: contentPhysical.width, height: contentPhysical.y + contentPhysical.height - textTop },
  };
}

app.whenReady().then(() => {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 900;
  const height = 500;
  win = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    useContentSize: true,
    alwaysOnTop: true,
    title: 'FocusCast input probe',
    backgroundColor: '#1b1b22',
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith('data:') });
  });
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => send({ type: 'ready', ...describeWindow() }), 300);
  });
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

  process.on('message', (cmd) => {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.cmd === 'cursor') {
      const dip = screen.getCursorScreenPoint();
      send({ type: 'cursor', dip, physical: screen.dipToScreenPoint(dip) });
    } else if (cmd.cmd === 'move') {
      const [x, y] = win.getPosition();
      win.setPosition(x + cmd.dx, y + cmd.dy);
      setTimeout(() => send({ type: 'moved', ...describeWindow() }), 150);
    } else if (cmd.cmd === 'quit') {
      app.quit();
    }
  });
});

app.on('window-all-closed', () => app.quit());
