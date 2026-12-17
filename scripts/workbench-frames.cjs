// Render only the two generated SVG test scenes, independent of FFmpeg's optional SVG decoder.
const { app, BrowserWindow } = require('electron');
const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const fixture = process.env.FOCUSCAST_WORKBENCH_FIXTURE;
if (!fixture) throw Error('Missing workbench fixture');
app.setPath('userData', join(fixture, 'userdata'));
app.whenReady().then(async () => {
  const frames = JSON.parse(await readFile(join(fixture, 'frames.json'), 'utf8'));
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await window.loadURL('about:blank');
  for (const name of Object.keys(frames)) {
    const svg = Buffer.from(frames[name]).toString('base64');
    const data = await window.webContents.executeJavaScript(`(async () => {
      const image = new Image();
      image.src = "data:image/svg+xml;base64,${svg}";
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    await writeFile(join(fixture, name + '.png'), Buffer.from(data, 'base64'));
  }
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
