/** Build a self-contained offline review file from the exact measured traces. */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const rawPath = process.argv[2];
if (!rawPath) throw new Error('Pass the opt-in test JSON path');
const raw = JSON.parse(readFileSync(rawPath, 'utf8'));
const r = value => Math.round(value * 10000) / 10000;
const frames = raw.variants.map(({ id, sampled }) => ({
  id, frames: sampled.map(({ cx, cy, scale }) => [r(cx), r(cy), r(scale)]),
}));
const { operations, map, boundaries, edits, duration, latency, environment, pieces, projection } = raw;
const demoData = { operations, map, boundaries, edits, duration, frames, pieces, projection };
const template = readFileSync(here('demo.template.html'), 'utf8');
writeFileSync(here('demo.html'), template.replace('{"fixture":"replace-me"}', () =>
  JSON.stringify(demoData).replaceAll('<', '\\u003c')));
const evidence = { environment, latency, duration, map,
  variants: raw.variants.map(({ sampled: _, ...summary }) => summary),
  candidateShots: raw.candidateShots, candidateProtectedEpochs: raw.candidateProtectedEpochs };
writeFileSync(here('measured.json'), JSON.stringify(evidence, null, 2) + '\n');
