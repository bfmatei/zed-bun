import type { Position, Range } from './protocol.ts';

export function createLineStarts(text: string): number[] {
  const starts = [0];

  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) {
      starts.push(index + 1);
    }
  }

  return starts;
}

export function positionAt(starts: number[], offset: number): Position {
  let low = 0;
  let high = starts.length - 1;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);

    if ((starts[middle] ?? 0) <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  return { line: low, character: offset - (starts[low] ?? 0) };
}

export function offsetAt(starts: number[], text: string, position: Position): number {
  const start = starts[position.line];

  if (start === undefined) {
    return text.length;
  }

  return Math.min(start + position.character, text.length);
}

export function wordEnd(text: string, offset: number): number {
  let end = offset;

  while (end < text.length && /[\w$]/.test(text[end] ?? '')) {
    end += 1;
  }

  return end > offset ? end : Math.min(offset + 1, text.length);
}

export function rangesOverlap(a: Range, b: Range): boolean {
  return !isBefore(a.end, b.start) && !isBefore(b.end, a.start);
}

function isBefore(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}
