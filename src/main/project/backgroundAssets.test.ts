import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createBackgroundAssets } from './backgroundAssets';

const fakeSignature = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPioAAAAASUVORK5CYII=', 'base64');

it('copies an admitted local image as a project asset and reads only its unchanged content-addressed copy', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'focuscast-asset-'));
  try {
    const project = path.join(dir,'project');
    await fs.mkdir(project);
    const selected = path.join(dir,'selected.png');
    await fs.writeFile(selected,fakeSignature);
    const assets = createBackgroundAssets({ directory: (id) => id === 'owned' ? project : undefined, reencode: (b) => b });
    const ref = await assets.add('owned',selected);
    expect(ref).toMatch(/^assets\/bg-[a-f0-9]+\.png$/);
    expect(await assets.add('owned',selected)).toBe(ref);
    expect(Buffer.from((await assets.get('owned',ref))!.png)).toEqual(fakeSignature);
    expect(await assets.get('unknown',ref)).toBeNull();
    expect(await assets.get('owned','../selected.png')).toBeNull();
    await fs.writeFile(path.join(project,ref),Buffer.concat([fakeSignature,Buffer.from('modified')]));
    expect(await assets.get('owned',ref)).toBeNull();
    await expect(assets.add('owned',selected)).rejects.toThrow();
  } finally { await fs.rm(dir,{ recursive: true, force: true }); }
});
