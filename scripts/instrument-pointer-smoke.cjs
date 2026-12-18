/* Optional measurements for #22. Only use in a disposable copy, never a checkout. */
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const assert = require('node:assert/strict');
assert.ok(!existsSync('.git') && existsSync('.focuscast-pointer-probe-copy'),
  'Use a disposable source copy with .focuscast-pointer-probe-copy, not a checkout');
const hook = "(globalThis as { __focuscastPointerMetric?: (name: string, data?: unknown) => void }).__focuscastPointerMetric?.";
function inject(file, targets) {
  let source = readFileSync(file, 'utf8');
  assert.ok(!source.includes(hook), 'Already instrumented: ' + file);
  for (const [anchor, replacement] of targets) {
    assert.equal(source.split(anchor).length, 2, 'Instrumentation anchor changed in ' + file);
    source = source.replace(anchor, replacement);
  }
  writeFileSync(file, source);
}
const metric = (anchor, name) => [anchor, "  " + hook + "('" + name + "');\n" + anchor];
inject('src/render/projectScene.ts', [
  metric('  const project = deepClone(snapshot)', 'scene'),
  metric('  const cursor = buildCursorTrack', 'cursorTrack'),
  metric('  const camera = buildCameraTrajectory', 'camera'),
]);
inject('src/ui/project/previewTransport.ts', [
  metric('  const { video, audio, time, timing } = opts;', 'transport'),
]);
const paint = '      for (const pass of state.passes) pass.render(passFrame);';
inject('src/render/compositor.ts', [
  ['  const gl = getWebGL2(canvas,',
    "  if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement && canvas.closest('.project-preview__stage')) " + hook + "('compositor');\n  const gl = getWebGL2(canvas,"],
  [paint, paint + "\n      if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement && canvas.closest('.project-preview__stage')) " + hook + `('paint', {
        size: ctx.style.cursor.size, drawn: ctx.pointer?.cursor?.size ?? null, shortEdge: Math.min(width, height),
        mediaTime: frame instanceof HTMLVideoElement ? frame.currentTime : null,
      });`],
]);
