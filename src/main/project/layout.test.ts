import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkProjectRef,
  formatProjectDirName,
  isPathInside,
  projectPaths,
  PROJECT_REFS,
  resolveProjectRef,
  sanitizeFileName,
} from './layout';

describe('formatProjectDirName', () => {
  const date = new Date(2026, 0, 5, 9, 7, 3); // local time

  it('uses a sortable local timestamp', () => {
    expect(formatProjectDirName(date)).toBe('2026-01-05 09.07.03');
  });

  it('appends a sanitized title and drops an empty one', () => {
    expect(formatProjectDirName(date, 'Demo: v2/final?')).toBe('2026-01-05 09.07.03 Demo_ v2_final_');
    expect(formatProjectDirName(date, '  ...  ')).toBe('2026-01-05 09.07.03');
  });
});

describe('sanitizeFileName', () => {
  it('replaces characters Windows forbids and control characters', () => {
    expect(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j\u0001k')).toBe('a_b_c_d_e_f_g_h_i_j_k');
  });

  it('collapses whitespace and strips trailing dots and spaces', () => {
    expect(sanitizeFileName('  my \t\n project. . ')).toBe('my project');
  });

  it('prefixes reserved device names', () => {
    expect(sanitizeFileName('CON')).toBe('_CON');
    expect(sanitizeFileName('nul.txt')).toBe('_nul.txt');
    expect(sanitizeFileName('com1')).toBe('_com1');
    expect(sanitizeFileName('console')).toBe('console');
  });

  it('limits the length in code points without splitting surrogate pairs', () => {
    const name = sanitizeFileName('😀'.repeat(100), 10);
    expect(Array.from(name)).toHaveLength(10);
    expect(name).toBe('😀'.repeat(10));
  });
});

describe('project-relative references', () => {
  it('accepts the default layout references', () => {
    for (const ref of Object.values(PROJECT_REFS)) expect(checkProjectRef(ref)).toBeUndefined();
    expect(checkProjectRef('media/screen_001.mp4')).toBeUndefined();
  });

  it.each([
    ['../outside.mp4'],
    ['media/../../outside.mp4'],
    ['./media/screen.mp4'],
    ['/etc/passwd'],
    ['//server/share/file.mp4'],
    ['C:/Windows/notepad.exe'],
    ['c:relative.mp4'],
    ['media\\screen.mp4'],
    ['\\\\server\\share\\file.mp4'],
    ['media//screen.mp4'],
    ['media/'],
    ['screen.mp4:hidden'],
    ['media/scr\u0000een.mp4'],
  ])('rejects %j', (ref) => {
    expect(checkProjectRef(ref)).toBeDefined();
    expect(() => resolveProjectRef(path.resolve('project'), ref)).toThrow();
  });

  it('resolves inside the project folder', () => {
    const dir = path.resolve('some', 'project');
    expect(resolveProjectRef(dir, 'media/screen.mp4')).toBe(path.join(dir, 'media', 'screen.mp4'));
    expect(projectPaths(dir).events).toBe(path.join(dir, 'events.jsonl'));
  });

  it('isPathInside requires a strict descendant', () => {
    const dir = path.resolve('root');
    expect(isPathInside(dir, path.join(dir, 'a', 'b'))).toBe(true);
    expect(isPathInside(dir, path.join(dir, '..a'))).toBe(true);
    expect(isPathInside(dir, dir)).toBe(false);
    expect(isPathInside(dir, path.resolve('root-sibling'))).toBe(false);
    expect(isPathInside(dir, path.resolve('root', '..', 'other'))).toBe(false);
  });
});
