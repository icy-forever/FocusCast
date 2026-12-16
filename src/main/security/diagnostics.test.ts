import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { DiagnosticKind } from './diagnostics';
import { createDiagnostics, diagnosticLine } from './diagnostics';

it('does not write private fields, codes, or free text even on nested errors', async () => {
  const at = new Date('2026-01-01T09:10:11Z');
  const redaction = { key: '<SYNTHETIC KEY LOG>', code: 'ENOSPC', path: 'fictional personal directory' };
  expect(JSON.parse(diagnosticLine('project_save_failed', redaction, at)!)).toEqual({
    at: at.toISOString(), kind: 'project_save_failed', code: 'ENOSPC',
  });
  expect(diagnosticLine('bad kind' as DiagnosticKind, redaction, at)).toBeUndefined();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'focuscast-diagnostics-'));
  try {
    const output = path.join(dir, 'logs', 'diagnostic.jsonl');
    const diagnostics = createDiagnostics(output, () => at);
    diagnostics.report('capture_device_permission', 'permission');
    diagnostics.report('export_failed', new Error('FAKE Ctrl+Secret and /unsafe/name included'));
    diagnostics.report('network_request_blocked', { code: 'FAKE_TOKEN', url: 'https://invalid.example/?FAKE_TOKEN', headers: redaction });
    await diagnostics.flush();
    const data = await fs.readFile(output,'utf8');
    expect(data).not.toMatch(/FAKE|Secret|unsafe|invalid|personal/);
    expect(data.trim().split('\n').map((line) => JSON.parse(line).kind)).toEqual(['capture_device_permission','export_failed','network_request_blocked']);
  } finally { await fs.rm(dir,{ recursive: true, force: true }); }
});
