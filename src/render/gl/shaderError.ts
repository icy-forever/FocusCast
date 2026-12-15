/**
 * Readable shader compile errors: the driver log plus the offending source lines with numbers.
 * Pure (no GL), so it is unit tested.
 */

/** Extracts 1-based line numbers from ANGLE/driver logs ("ERROR: 0:12: ..."). */
export function errorLines(log: string): number[] {
  const lines = new Set<number>();
  for (const match of log.matchAll(/(?:ERROR|WARNING):\s*\d+:(\d+):/g)) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n > 0) lines.add(n);
  }
  return [...lines].sort((a, b) => a - b);
}

/**
 * Formats `log` followed by the source lines around each reported line (`context` lines either
 * side), the reported lines marked with `>`. Falls back to the whole numbered source when the log
 * names no line.
 */
export function formatShaderLog(label: string, source: string, log: string, context = 2): string {
  const src = source.split('\n');
  const width = String(src.length).length;
  const fmt = (i: number, mark: boolean) => `${mark ? '>' : ' '} ${String(i + 1).padStart(width)} | ${src[i] ?? ''}`;
  const reported = errorLines(log).filter((n) => n <= src.length);
  const out: string[] = [`${label} failed to compile:`, log.trim(), ''];
  if (reported.length === 0) {
    src.forEach((_, i) => out.push(fmt(i, false)));
    return out.join('\n');
  }
  const marked = new Set(reported.map((n) => n - 1));
  let last = -1;
  for (const n of reported) {
    const from = Math.max(0, n - 1 - context, last + 1);
    const to = Math.min(src.length - 1, n - 1 + context);
    if (last >= 0 && from > last + 1) out.push('  ...');
    for (let i = from; i <= to; i++) out.push(fmt(i, marked.has(i)));
    last = Math.max(last, to);
  }
  return out.join('\n');
}
