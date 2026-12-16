/**
 * Text and layout decisions for the "could not open project" sheet, kept free of React and DOM
 * so they can be unit tested.
 */
import { BRAND } from '../../shared/brand';
import type { ProjectIssue } from '../../domain/model';
import type {
  MediaKey,
  MissingMediaItem,
  PendingMediaFailure,
  ProjectOpenError,
  SourceExcerpt,
} from '../../shared/project';

export const MEDIA_LABELS: Readonly<Record<MediaKey, string>> = Object.freeze({
  screen: '屏幕视频',
  audioSystem: '系统声音',
  audioMic: '麦克风',
  webcam: '摄像头',
  inputLog: '输入事件',
});

/** Field paths shown before the list is cut off with "…等 N 处". */
export const MAX_LISTED_ISSUES = 8;

export const UNCHANGED_NOTE = '原文件未被修改。';

export function unsupportedVersionMessage(formatVersion: number | undefined): string {
  const version = formatVersion === undefined ? '' : `（格式 v${formatVersion}）`;
  return `此工程由更新版本的 ${BRAND.name} 创建${version}，请升级后再打开。`;
}

export function positionLabel(line: number, column: number): string {
  return `第 ${line} 行，第 ${column} 列`;
}

/** Title and lead text for every failure except 'missing_media' (which has its own layout). */
export function openErrorText(result: ProjectOpenError): { title: string; body: string } {
  switch (result.reason) {
    case 'unsupported_version':
      return { title: '无法打开此工程', body: unsupportedVersionMessage(result.formatVersion) };
    case 'json_syntax':
      return { title: '工程文件已损坏，无法解析', body: 'project.json 不是有效的 JSON。' };
    case 'invalid':
      return { title: '工程文件内容无效', body: '以下字段不符合工程格式：' };
    case 'not_found':
      return { title: '找不到工程', body: '所选文件夹中没有 project.json。' };
    case 'not_allowed':
      return { title: '无法打开此文件夹', body: '只能打开工程文件夹中的工程，或在“打开工程”对话框里选择的文件夹。' };
    case 'read_failed':
      return { title: '无法读取工程文件', body: 'project.json 无法读取，可能被其他程序占用或没有访问权限。' };
    case 'needs_migration':
    case 'migration_failed':
      return { title: '无法升级旧版本工程', body: '这个旧版本工程无法转换为当前格式。' };
    case 'write_failed':
      return { title: '无法保存工程文件', body: '升级或更新后的 project.json 无法写入。' };
  }
}

/** Whether the "原文件未被修改" reassurance applies (nothing on disk was touched). */
export function showsUnchangedNote(result: ProjectOpenError): boolean {
  return result.reason !== 'not_found' && result.reason !== 'not_allowed';
}

/** Distinct field paths, capped at `max`, with the "…等 N 处" suffix when some are hidden. */
export function issueSummary(
  errors: readonly ProjectIssue[],
  max = MAX_LISTED_ISSUES,
): { readonly shown: readonly ProjectIssue[]; readonly more: string | undefined } {
  const seen = new Set<string>();
  const distinct: ProjectIssue[] = [];
  for (const issue of errors) {
    if (seen.has(issue.path)) continue;
    seen.add(issue.path);
    distinct.push(issue);
  }
  const shown = distinct.slice(0, max);
  return { shown, more: distinct.length > max ? `…等 ${distinct.length} 处` : undefined };
}

/** How a field path is displayed; the empty path means the whole file. */
export function issuePathLabel(path: string): string {
  return path === '' ? '(整个文件)' : path;
}

/**
 * Columns a string takes in a monospaced font: East Asian wide and fullwidth characters take
 * two. Used to place the caret under the right character.
 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += isWide(char.codePointAt(0) ?? 0) ? 2 : 1;
  return width;
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Spaces to put before the caret so it sits under the error character. */
export function caretIndent(excerpt: SourceExcerpt): string {
  const text = excerpt.lines.find((l) => l.number === excerpt.line)?.text ?? '';
  return ' '.repeat(displayWidth(text.slice(0, Math.max(0, excerpt.caretColumn - 1))));
}

/** Width of the line-number gutter, in characters. */
export function gutterWidth(excerpt: SourceExcerpt): number {
  return Math.max(...excerpt.lines.map((l) => String(l.number).length), 1);
}

export function missingItemStatusLabel(item: MissingMediaItem): string {
  switch (item.status) {
    case 'missing':
      return item.required ? '缺失 · 必需' : '缺失';
    case 'relinked':
      return '已重新指定';
    case 'dropped':
      return '已移除';
  }
}

/** Inline message after a failed relink or drop; undefined when nothing should be shown. */
export function pendingFailureMessage(reason: PendingMediaFailure, key: MediaKey): string | undefined {
  switch (reason) {
    case 'canceled':
      return undefined;
    case 'invalid_file':
      return `这个文件不能用作${MEDIA_LABELS[key]}，请选择其他文件。`;
    case 'copy_failed':
      return '无法把文件复制到工程文件夹，请检查磁盘空间和权限。';
    case 'required':
      return `${MEDIA_LABELS[key]}是必需的，不能移除。`;
    case 'not_missing':
    case 'unknown_pending':
      return '工程状态已变化，请关闭后重新打开工程。';
  }
}

/** The lead text of the missing-media sheet. */
export function missingMediaLead(items: readonly MissingMediaItem[]): string {
  return `工程引用的 ${items.length} 个文件找不到了。重新指定后，文件会复制到工程文件夹中。`;
}
