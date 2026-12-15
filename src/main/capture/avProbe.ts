/**
 * Dev-only probe recording for task 3.5. Started by `FOCUSCAST_AV_PROBE=<folder>` in an unpackaged
 * build: records ~8.5 s of system audio, microphone and webcam with the real devices, plays
 * 1 kHz beeps from the recorder window at known Source_Times, simulates a microphone and a
 * webcam disconnect, then measures beep onsets in the WAV files and writes probe_report.json.
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { createRecordingClock } from '../recording/clock';
import type { AvCaptureService } from './avCapture';
import { parseWavHeader } from './wav';

const BEEP_TIMES = [1, 2, 3, 4, 5, 6, 7];
const STOP_AT = 8.5;

const sleepUntil = (startMs: number, sec: number) =>
  new Promise<void>((r) => setTimeout(r, Math.max(0, startMs + sec * 1000 - Date.now())));

/** Onsets (s) of loud events: first 1 ms window above 25% of the file peak after ≥ 300 ms quiet. */
export function detectOnsets(samples: Float32Array, channels: number, sampleRate: number): number[] {
  const win = Math.round(sampleRate / 1000);
  const frames = Math.floor(samples.length / channels);
  const env: number[] = [];
  for (let f = 0; f < frames; f += win) {
    let m = 0;
    for (let i = f; i < Math.min(frames, f + win); i++) {
      for (let c = 0; c < channels; c++) m = Math.max(m, Math.abs(samples[i * channels + c] ?? 0));
    }
    env.push(m);
  }
  const peak = Math.max(0, ...env);
  if (peak < 1e-4) return [];
  const thr = peak * 0.25;
  const onsets: number[] = [];
  let quiet = 300;
  for (let i = 0; i < env.length; i++) {
    if ((env[i] ?? 0) >= thr) {
      if (quiet >= 300) onsets.push((i * win) / sampleRate);
      quiet = 0;
    } else {
      quiet++;
    }
  }
  return onsets;
}

function ffprobe(file: string): Promise<unknown> {
  const exe = path.join(app.getAppPath(), 'resources', 'ffmpeg', 'ffprobe.exe');
  return new Promise((resolve) => {
    execFile(exe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height,avg_frame_rate,nb_frames,sample_rate,channels,duration', '-count_frames', '-of', 'json', file], (error, stdout, stderr) => {
      if (error) resolve({ error: stderr || String(error) });
      else {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve({ raw: stdout });
        }
      }
    });
  });
}

export async function runAvProbe(av: AvCaptureService, outDir: string): Promise<void> {
  // Keeps the app alive while the recorder window opens and closes.
  const keepAlive = new BrowserWindow({ show: false, width: 100, height: 100 });
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const paths = {
      mediaDir: outDir,
      audioSystem: path.join(outDir, 'audio_system.wav'),
      audioMic: path.join(outDir, 'audio_mic.wav'),
      webcam: path.join(outDir, 'webcam.mp4'),
    };
    const prep = await av.prepare({ systemAudio: true, mic: { enabled: true, deviceId: null }, webcam: { enabled: true, deviceId: null } });
    console.info('[av-probe] prepared', JSON.stringify(prep));

    const clock = createRecordingClock();
    const startHrMs = Number(process.hrtime.bigint()) / 1e6;
    clock.start();
    const wallStart = Date.now();
    av.start(clock, paths);

    const scheduled = (await av.probe({ type: 'probeBeeps', atHrMs: BEEP_TIMES.map((s) => startHrMs + s * 1000) })) ?? [];
    const scheduledSec = scheduled.map((ms) => (ms - startHrMs) / 1000);

    await sleepUntil(wallStart, 3.3);
    void av.probe({ type: 'probeDisconnect', key: 'audioMic' });
    await sleepUntil(wallStart, 4.2);
    void av.probe({ type: 'probeDisconnect', key: 'webcam' });
    await sleepUntil(wallStart, 4.7);
    void av.probe({ type: 'probeReconnect', key: 'audioMic' });
    await sleepUntil(wallStart, 6.2);
    void av.probe({ type: 'probeReconnect', key: 'webcam' });
    await sleepUntil(wallStart, STOP_AT);

    clock.stop();
    const result = await av.stop();

    const analysis: Record<string, unknown> = {};
    for (const t of result.tracks) {
      if (t.key === 'webcam') {
        analysis[t.key] = { ffprobe: await ffprobe(t.path) };
        continue;
      }
      const buf = fs.readFileSync(t.path);
      const h = parseWavHeader(buf);
      const samples = new Float32Array(buf.buffer.slice(buf.byteOffset + h.dataOffset, buf.byteOffset + h.dataOffset + h.dataBytes));
      const onsets = detectOnsets(samples, h.channels, h.sampleRate);
      const offsetsMs = scheduledSec.map((s) => {
        const near = onsets.reduce<number | null>((best, o) => (best === null || Math.abs(o - s) < Math.abs(best - s) ? o : best), null);
        return near !== null && Math.abs(near - s) < 0.4 ? Math.round((near - s) * 1000 * 10) / 10 : null;
      });
      analysis[t.key] = {
        header: h,
        fileDurationSec: h.dataBytes / (4 * h.channels) / h.sampleRate,
        onsetsSec: onsets.map((o) => Math.round(o * 1000) / 1000),
        beepOffsetsMs: offsetsMs,
        ffprobe: await ffprobe(t.path),
      };
    }
    const report = { clockDurationSec: clock.now(), scheduledBeepSec: scheduledSec, prepare: prep, result, analysis };
    fs.writeFileSync(path.join(outDir, 'probe_report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.info('[av-probe] report written', path.join(outDir, 'probe_report.json'));
  } catch (error) {
    console.error('[av-probe] failed', error);
    av.dispose();
  } finally {
    keepAlive.destroy();
  }
}
