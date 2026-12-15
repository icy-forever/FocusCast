#!/usr/bin/env node
// @ts-check
/**
 * Downloads the pinned Windows x64 FFmpeg build into resources/ffmpeg/ (gitignored).
 *
 *   npm run fetch:ffmpeg            # download if missing, then report capture filters
 *   npm run fetch:ffmpeg -- --force # re-extract even if the pinned build is already present
 *
 * Development-time only. The running app never downloads anything (Requirement 27.8); it
 * resolves the bundled binary from resources/ffmpeg in dev and from
 * <process.resourcesPath>/ffmpeg when packaged (see src/main/capture/capabilities.ts).
 *
 * The archive is verified against a pinned SHA-256 before anything is extracted, and cached in
 * node_modules/.cache so a forced re-extract does not download again.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Pinned build: FFmpeg 9.1 release, gyan.dev "essentials" variant (static, GPLv3), from the
 * versioned GitHub mirror. The gfxcapture (Windows Graphics Capture) source filter entered
 * FFmpeg in 8.1 and ddagrab in 5.1; report() below confirms both are compiled in.
 * The checksum equals the one gyan.dev publishes in ffmpeg-release-essentials.zip.sha256 for 9.1.
 */
const BUILD = Object.freeze({
  version: '9.1',
  variant: 'essentials',
  source: 'https://www.gyan.dev/ffmpeg/builds/',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  archiveRoot: 'ffmpeg-9.1-essentials_build',
});

/** Archive member (relative to archiveRoot) → file name in resources/ffmpeg. */
const FILES = Object.freeze([
  ['bin/ffmpeg.exe', 'ffmpeg.exe'],
  ['bin/ffprobe.exe', 'ffprobe.exe'],
  ['LICENSE', 'LICENSE.txt'],
]);

/** Filters the capture service can use; see selectCaptureBackend in capabilities.ts. */
const CAPTURE_FILTERS = Object.freeze(['gfxcapture', 'ddagrab']);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'resources', 'ffmpeg');
const CACHE_DIR = join(ROOT, 'node_modules', '.cache', 'focuscast-ffmpeg');
const ARCHIVE_PATH = join(CACHE_DIR, `${BUILD.archiveRoot}.zip`);
const MANIFEST_PATH = join(OUT_DIR, 'BUILD.json');

/** @param {string} path */
async function sha256File(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

async function isInstalled() {
  if (!existsSync(MANIFEST_PATH)) return false;
  try {
    const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
    if (manifest.sha256 !== BUILD.sha256) return false;
  } catch {
    return false;
  }
  return FILES.every(([, name]) => existsSync(join(OUT_DIR, name)));
}

async function download() {
  await mkdir(CACHE_DIR, { recursive: true });
  const partPath = `${ARCHIVE_PATH}.part`;
  console.log(`Downloading ${BUILD.url}`);

  const response = await fetch(BUILD.url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed: HTTP ${response.status} ${response.statusText}`);
  }
  const total = Number(response.headers.get('content-length')) || 0;
  const hash = createHash('sha256');
  let received = 0;
  let lastReported = -1;

  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      received += chunk.length;
      if (total > 0) {
        const percent = Math.floor((received / total) * 10) * 10;
        if (percent !== lastReported) {
          lastReported = percent;
          console.log(`  ${percent}% (${(received / 1048576).toFixed(1)} MiB)`);
        }
      }
      callback(null, chunk);
    },
  });

  // The web stream type from fetch() is compatible with Readable.fromWeb at runtime.
  await pipeline(Readable.fromWeb(/** @type {any} */ (response.body)), meter, createWriteStream(partPath));

  const digest = hash.digest('hex');
  if (digest !== BUILD.sha256) {
    await rm(partPath, { force: true });
    throw new Error(`SHA-256 mismatch: expected ${BUILD.sha256}, got ${digest}`);
  }
  await rename(partPath, ARCHIVE_PATH);
  console.log(`Verified SHA-256 ${digest}`);
}

async function ensureArchive() {
  if (existsSync(ARCHIVE_PATH)) {
    const digest = await sha256File(ARCHIVE_PATH);
    if (digest === BUILD.sha256) {
      console.log(`Using cached archive ${ARCHIVE_PATH}`);
      return;
    }
    console.log('Cached archive checksum does not match, downloading again.');
    await rm(ARCHIVE_PATH, { force: true });
  }
  await download();
}

/** Windows ships bsdtar as System32\tar.exe, which reads zip archives. */
function windowsTar() {
  return join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
}

async function extract() {
  const workDir = await mkdtemp(join(tmpdir(), 'focuscast-ffmpeg-'));
  try {
    const members = FILES.map(([member]) => `${BUILD.archiveRoot}/${member}`);
    await execFileAsync(windowsTar(), ['-xf', ARCHIVE_PATH, '-C', workDir, ...members]);
    await mkdir(OUT_DIR, { recursive: true });
    for (const [member, name] of FILES) {
      await copyFile(join(workDir, BUILD.archiveRoot, member), join(OUT_DIR, name));
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  const manifest = { ...BUILD, files: FILES.map(([, name]) => name) };
  await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Extracted ${FILES.map(([, name]) => name).join(', ')} to ${OUT_DIR}`);
}

async function report() {
  const ffmpeg = join(OUT_DIR, 'ffmpeg.exe');
  const run = (/** @type {string[]} */ args) =>
    execFileAsync(ffmpeg, ['-hide_banner', ...args], {
      timeout: 15_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });

  const { stdout: versionOut } = await run(['-version']);
  console.log(versionOut.split(/\r?\n/, 1)[0]);

  const { stdout: filtersOut } = await run(['-filters']);
  // Filter rows look like " .. gfxcapture        |->V       Capture graphics/screen ...".
  // The flag column has 2 characters in FFmpeg 8+ and 3 in older releases.
  const names = new Set(
    filtersOut
      .split(/\r?\n/)
      .map((line) => /^\s+[A-Z.]{2,3}\s+(\S+)\s+[AVN|]+->[AVN|]+(?:\s|$)/.exec(line)?.[1])
      .filter((name) => name !== undefined),
  );
  for (const filter of CAPTURE_FILTERS) {
    console.log(`  ${filter}: ${names.has(filter) ? 'available' : 'MISSING'}`);
  }

  if (!names.has('ddagrab')) {
    throw new Error('This FFmpeg build has no ddagrab filter; screen capture would be impossible.');
  }
  if (!names.has('gfxcapture')) {
    console.warn('Warning: gfxcapture is missing. Window capture is unavailable; monitor capture falls back to ddagrab.');
  }
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('FocusCast bundles a Windows x64 FFmpeg build; run this script on Windows.');
  }
  const force = process.argv.includes('--force');
  if (!force && (await isInstalled())) {
    console.log(`FFmpeg ${BUILD.version} (${BUILD.variant}) is already in ${OUT_DIR}`);
  } else {
    await ensureArchive();
    await extract();
  }
  await report();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
