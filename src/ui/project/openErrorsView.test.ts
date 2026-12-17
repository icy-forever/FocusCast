import { describe, expect, it } from 'vitest';
import type { ProjectOpenError } from '../../shared/project';
import {
  caretIndent,
  displayWidth,
  gutterWidth,
  issueSummary,
  missingItemStatusLabel,
  openErrorText,
  pendingFailureMessage,
  positionLabel,
  showsUnchangedNote,
  unsupportedVersionMessage,
} from './openErrorsView';

describe('messages', () => {
  it('asks the user to upgrade for a newer format version', () => {
    expect(unsupportedVersionMessage(3)).toBe('此工程由更新版本的 Dotcue · 落点 创建（格式 v3），请升级后再打开。');
    const result: ProjectOpenError = { ok: false, reason: 'unsupported_version', errors: [], formatVersion: 3 };
    expect(openErrorText(result).body).toBe(unsupportedVersionMessage(3));
  });

  it('formats the syntax error position', () => {
    expect(positionLabel(5, 3)).toBe('第 5 行，第 3 列');
    expect(openErrorText({ ok: false, reason: 'json_syntax', errors: [] }).title).toBe('工程文件已损坏，无法解析');
  });

  it('reassures that the file was not modified unless nothing was read', () => {
    expect(showsUnchangedNote({ ok: false, reason: 'json_syntax', errors: [] })).toBe(true);
    expect(showsUnchangedNote({ ok: false, reason: 'write_failed', errors: [] })).toBe(true);
    expect(showsUnchangedNote({ ok: false, reason: 'not_found', errors: [] })).toBe(false);
  });

  it('labels missing items and hides cancelled dialogs', () => {
    expect(missingItemStatusLabel({ key: 'screen', ref: 'media/screen.mp4', required: true, status: 'missing' })).toBe('缺失 · 必需');
    expect(missingItemStatusLabel({ key: 'webcam', ref: 'media/webcam.mp4', required: false, status: 'dropped' })).toBe('已移除');
    expect(pendingFailureMessage('canceled', 'screen')).toBeUndefined();
    expect(pendingFailureMessage('invalid_file', 'audioMic')).toContain('麦克风');
  });
});

describe('issueSummary', () => {
  const issues = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `zoomSegments[${i}].end`, message: 'bad' }));

  it('lists up to 8 distinct paths and counts all of them', () => {
    expect(issueSummary(issues(3))).toEqual({ shown: issues(3), more: undefined });
    const many = issueSummary([...issues(12), ...issues(2)]);
    expect(many.shown).toHaveLength(8);
    expect(many.more).toBe('…等 12 处');
  });
});

describe('excerpt layout', () => {
  it('measures East Asian wide characters as two columns', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('你好"')).toBe(5);
    expect(displayWidth('ｘ')).toBe(2);
  });

  it('indents the caret by the display width of the text before it', () => {
    const excerpt = {
      lines: [
        { number: 9, text: '  "text": "你好",' },
        { number: 10, text: '  oops' },
      ],
      line: 9,
      caretColumn: 16,
    };
    // The 15 code units before the caret take 17 columns: 你 and 好 are two columns each.
    expect(caretIndent(excerpt)).toBe(' '.repeat(17));
    expect(gutterWidth(excerpt)).toBe(2);
  });
});
