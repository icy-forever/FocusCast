import { createHash } from 'node:crypto';
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { backgroundAssetRef, type BackgroundImage } from '../../shared/backgroundAssets';
import { errorCode } from './atomicWrite';
import { isPathInside } from './layout';

const limit = 16 * 1024 * 1024;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const remote = (file: string) => /^(?:\\\\|\/\/)/.test(file);

function reasonable(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 32_000_000;
}

function localImage(bytes: Buffer): boolean {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(signature) && bytes.toString('ascii',12,16) === 'IHDR')
    return reasonable(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (!bytes.subarray(0, 2).equals(Buffer.from([0xff,0xd8]))) return false;
  // Read the JPEG image dimensions before the native decoder allocates a pixel buffer.
  for (let i = 2; i + 4 < bytes.length;) {
    if (bytes[i++] !== 0xff) return false;
    while (bytes[i] === 0xff) i++;
    const mark = bytes[i++];
    if (mark === undefined || mark === 0xda || mark === 0xd9 || i + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(i);
    if (length < 2 || i + length > bytes.length) return false;
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4,0xc8,0xcc].includes(mark))
      return length >= 7 && reasonable(bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3));
    i += length;
  }
  return false;
}
async function readRegular(file: string): Promise<Buffer> {
  if (remote(file)) throw new Error('Network files are not supported');
  const l = await lstat(file);
  if (!l.isFile() || l.isSymbolicLink() || l.size > limit) throw new Error('Only a regular image below 16 MB is supported');
  const h = await open(file, 'r');
  try {
    const b = Buffer.alloc(l.size + 1);
    const { bytesRead } = await h.read(b, 0, b.length, 0);
    if (bytesRead > l.size) throw new Error('File changed while reading');
    return b.subarray(0, bytesRead);
  } finally { await h.close(); }
}

async function localDir(dir: string, create: boolean): Promise<string> {
  if (remote(dir)) throw new Error('Network directories are not supported');
  const parent = await realpath(dir);
  if (remote(parent)) throw new Error('Network directories are not supported');
  const where = join(parent, 'assets');
  if (create) await mkdir(where).catch((e) => { if (errorCode(e) !== 'EEXIST') throw e; });
  const inode = await lstat(where);
  if (inode.isSymbolicLink() || !inode.isDirectory()) throw new Error('Assets must be local to the project');
  const resolved = await realpath(where);
  if (!isPathInside(parent, resolved)) throw new Error('Assets must be local to the project');
  return resolved;
}

export function createBackgroundAssets(deps: {
  readonly directory: (projectId: string) => string | undefined;
  readonly reencode: (source: Buffer) => Buffer | null;
}) {
  return {
    async add(id: string, selected: string): Promise<string> {
      const dir = deps.directory(id);
      if (!dir) throw new Error('请打开工程后再设置背景。');
      const data = await readRegular(selected);
      const png = localImage(data) ? deps.reencode(data) : null;
      if (!png || !png.subarray(0, 8).equals(signature) || png.length > limit) throw new Error('请选择能解码的 PNG 或 JPEG，且小于 16 MB。');
      const assets = await localDir(dir, true);
      const hash = createHash('sha256').update(png).digest('hex');
      const filename = `bg-${hash}.png`;
      const target = join(assets, filename);
      try { await writeFile(target, png, { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if (errorCode(error) !== 'EEXIST' || !(await readRegular(target)).equals(png)) throw error;
      }
      return `assets/${filename}`;
    },
    async get(id: string, ref: string): Promise<BackgroundImage | null> {
      const dir = deps.directory(id);
      if (!dir || !backgroundAssetRef.test(ref)) return null;
      try {
        const assets = await localDir(dir, false);
        const png = await readRegular(join(assets, ref.slice('assets/'.length)));
        if (!png.subarray(0, 8).equals(signature) || ref !== `assets/bg-${createHash('sha256').update(png).digest('hex')}.png`) return null;
        return { ref, png: Uint8Array.from(png) };
      } catch { return null; }
    },
  };
}
export type BackgroundAssets = ReturnType<typeof createBackgroundAssets>;
