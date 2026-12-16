import type { VideoEncoder } from '../capture/ffmpegArgs';
import { createTimeMapper, type TimePiece } from '../../domain/timeMapper';
import { computeLayout, layoutInputFromProject } from '../../domain/layout';
import type { ProjectModel } from '../../domain/model';
import type { ExportOptions } from '../../shared/export';

const SECOND_EPS = 1e-9;
const num = (x: number) => String(Number(x.toFixed(9)));

export function planExport(project: ProjectModel, options: ExportOptions) {
  const time = createTimeMapper(project.duration, project.cutRanges, project.speedRanges);
  const output = time.totalOutput();
  if (output <= SECOND_EPS) throw new Error('没有可导出的成片内容。');
  const layout = layoutInputFromProject(project);
  const ref = computeLayout(layout, 720);
  const shortEdge = options.format === 'mp4' ? options.shortEdge
    : Math.max(2, 2 * Math.round((options.width * Math.min(1, ref.canvas.height / ref.canvas.width)) / 2));
  const { canvas: { width, height } } = computeLayout(layout, shortEdge);
  const frames = Math.max(1, Math.ceil(output * options.fps - SECOND_EPS));
  return { time, output, frames, width, height, shortEdge, fps: options.fps };
}
export type ExportPlan = ReturnType<typeof planExport>;

export function estimateExportBytes(options: ExportOptions, p: ExportPlan): { file: number; scratch: number } {
  const pixels = p.width * p.height;
  if (options.format === 'gif') return {
    file: Math.ceil(pixels * p.frames * 0.25), scratch: Math.ceil(pixels * p.frames * 3.2),
  };
  const quality = options.quality === 'standard' ? 0.08 : options.quality === 'high' ? 0.16 : 0.26;
  return { file: Math.ceil((p.frames * pixels * quality) / 8 + p.output * 32_000 + 2_000_000), scratch: 0 };
}

/** FFmpeg's safe atempo range [0.5, 2]; chaining maintains pitch at 0.25–8×. */
export function tempoFilters(speed: number): string[] {
  if (!Number.isFinite(speed) || speed < 0.25 || speed > 8) throw new RangeError('Invalid playback speed');
  let rest = speed;
  const result: string[] = [];
  while (rest > 2 + SECOND_EPS) { result.push('atempo=2'); rest /= 2; }
  while (rest < 0.5 - SECOND_EPS) { result.push('atempo=0.5'); rest /= 0.5; }
  if (Math.abs(rest - 1) > SECOND_EPS) result.push(`atempo=${num(rest)}`);
  return result;
}

export interface AudioInput { readonly path: string; readonly volume: number }

/** Compose local fixed-rate tracks, then apply the same cut/speed map used by the camera. */
export function mixFilter(
  pieces: readonly TimePiece[], sourceDuration: number, inputs: readonly AudioInput[],
  clickInput: boolean, muteSpeed: boolean,
): string {
  const rows: string[] = [`anullsrc=r=48000:cl=stereo:d=${num(sourceDuration)}[silence]`];
  const mix = ['[silence]'];
  for (const [i, audio] of inputs.entries()) {
    rows.push(`[${i + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${num(audio.volume)}[a${i}]`);
    mix.push(`[a${i}]`);
  }
  rows.push(mix.length === 1
    ? '[silence]anull[base]'
    : `${mix.join('')}amix=inputs=${mix.length}:duration=longest:normalize=0[base]`);
  rows.push(pieces.length === 1
    ? '[base]anull[s0]'
    : `[base]asplit=${pieces.length}${pieces.map((_, i) => `[s${i}]`).join('')}`);

  for (const [i, p] of pieces.entries()) {
    const seconds = p.outputEnd - p.outputStart;
    const edge = Math.min(0.01, seconds / 2);
    const filters = [`atrim=start=${num(p.sourceStart)}:end=${num(p.sourceEnd)}`, 'asetpts=PTS-STARTPTS', ...tempoFilters(p.speed)];
    if (muteSpeed && p.speed !== 1) filters.push('volume=0');
    filters.push(`apad=whole_dur=${num(seconds)}`, `atrim=duration=${num(seconds)}`);
    if (i === 0 ? p.sourceStart > 0 : pieces[i - 1]!.sourceEnd < p.sourceStart - SECOND_EPS) {
      filters.push(`afade=t=in:d=${num(edge)}`);
    }
    if (i + 1 === pieces.length ? p.sourceEnd < sourceDuration : p.sourceEnd < pieces[i + 1]!.sourceStart - SECOND_EPS) {
      filters.push(`afade=t=out:st=${num(seconds - edge)}:d=${num(edge)}`);
    }
    rows.push(`[s${i}]${filters.join(',')}[out${i}]`);
  }
  rows.push(pieces.length === 1
    ? '[out0]anull[edited]'
    : `${pieces.map((_, i) => `[out${i}]`).join('')}concat=n=${pieces.length}:v=0:a=1[edited]`);
  if (clickInput) {
    rows.push(`[${inputs.length + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[click]`);
    rows.push('[edited][click]amix=inputs=2:duration=longest:normalize=0,apad=pad_dur=0.2[mixed]');
  } else rows.push('[edited]apad=pad_dur=0.2[mixed]');
  return rows.join(';\n');
}

function encoderFlags(codec: VideoEncoder, quality: Extract<ExportOptions, { format: 'mp4' }>['quality']): string[] {
  const q = quality === 'standard' ? 24 : quality === 'high' ? 19 : 15;
  switch (codec) {
    case 'h264_nvenc': return ['-preset', 'p5', '-rc', 'vbr', '-cq', String(q), '-b:v', '0'];
    case 'h264_qsv': return ['-global_quality', String(q)];
    case 'h264_amf': return ['-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q)];
    case 'libx264': return ['-preset', 'fast', '-crf', String(q)];
  }
}

const rawSource = (plan: ExportPlan): string[] => [
  '-protocol_whitelist', 'file,pipe', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${plan.width}x${plan.height}`, '-framerate', String(plan.fps), '-i', 'pipe:0',
];

export function makeRawArgs(p: ExportPlan, opts: ExportOptions, destination: string, params?: {
  readonly encoder: VideoEncoder; readonly audio: readonly AudioInput[]; readonly clicks?: string; readonly filter: string;
}): string[] {
  const base = ['-hide_banner', '-loglevel', 'error', '-y', ...rawSource(p)];
  if (opts.format === 'gif') {
    return [...base, '-an', '-c:v', 'ffv1', '-pix_fmt', 'bgra', '-f', 'matroska', destination];
  }
  if (!params) throw new Error('Missing MP4 encoder configuration');
  const codec = params.encoder;
  for (const input of params.audio) base.push('-protocol_whitelist', 'file,pipe', '-i', input.path);
  if (params.clicks) base.push('-protocol_whitelist', 'file,pipe', '-i', params.clicks);
  return [
    ...base, '-/filter_complex', params.filter, '-map', '0:v:0', '-map', '[mixed]',
    '-c:v', codec, ...encoderFlags(codec, opts.quality), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-map_metadata', '-1', '-movflags', '+faststart',
    '-t', num(p.frames / p.fps), '-f', 'mp4', destination,
  ];
}

export function gifArgs(width: number, intermediate: string, palette: string, out: string) {
  const common = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', intermediate];
  const scale = `scale=${width}:-2:flags=lanczos`;
  return {
    palette: [...common, '-vf', `${scale},palettegen=stats_mode=diff`, '-frames:v', '1', '-threads', '1', palette],
    encode: [...common, '-protocol_whitelist', 'file,pipe', '-i', palette, '-lavfi', `${scale}[pix];[pix][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
      '-loop', '0', '-map_metadata', '-1', '-f', 'gif', out],
  };
}
