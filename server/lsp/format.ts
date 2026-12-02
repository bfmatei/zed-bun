import type { Range, TextEdit } from './protocol.ts';
import { createLineStarts, positionAt } from './text.ts';

export function buildFormatArgs(path: string, range?: { start: number; end: number }): string[] {
  return [
    'fmt',
    '--no-script',
    '--stdin-filepath',
    path,
    ...(range === undefined ? [] : [`--range-start=${range.start}`, `--range-end=${range.end}`]),
  ];
}

export function buildFormatEdits(text: string, formatted: string): TextEdit[] {
  if (formatted === text) {
    return [];
  }

  const starts = createLineStarts(text);
  const range: Range = { start: { line: 0, character: 0 }, end: positionAt(starts, text.length) };

  return [{ range, newText: formatted }];
}
