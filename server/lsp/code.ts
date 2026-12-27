export interface Span {
  start: number;
  end: number;
}

export interface Part extends Span {
  kind: 'text' | 'expression';
}

export interface Template extends Span {
  parts: Part[];
}

export interface Scan {
  skipped: Span[];
  templates: Template[];
}

export interface MaskedCode {
  code: string;
  templateEnds: Map<number, number>;
}

const REGEX_AFTER = new Set([
  '',
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '~',
  '^',
]);

const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'instanceof',
  'yield',
  'await',
]);

const URL_SCHEME = /\b(?:https?|wss?|file):$/;
const WORD = /[\w$]$/;
const WORD_BEFORE_STRING = /(?:^|[^\w$])(?:from|import|default)$/;

export function scanCode(source: string): Scan {
  const scan: Scan = { skipped: [], templates: [] };

  scanExpression(source, 0, false, scan);

  return scan;
}

export function maskCode(source: string): MaskedCode {
  const { skipped, templates } = scanCode(source);
  const parts: string[] = [];
  let cursor = 0;

  for (const { start, end } of skipped) {
    parts.push(source.slice(cursor, start), ' '.repeat(end - start));
    cursor = end;
  }

  parts.push(source.slice(cursor));

  return {
    code: parts.join(''),
    templateEnds: new Map(templates.map(({ start, end }) => [start, end])),
  };
}

function scanExpression(
  source: string,
  start: number,
  inInterpolation: boolean,
  scan: Scan,
): number {
  let index = start;
  let depth = 0;
  let previous = '';

  function skipTo(end: number): void {
    const stop = Math.min(end, source.length);

    scan.skipped.push({ start: index, end: stop });
    index = stop;
  }

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (/\s/.test(char)) {
      index += 1;
    } else if (char === '/' && next === '/' && isAfterUrlScheme(source, index)) {
      previous = 'a';
      index += 2;
    } else if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', index);

      skipTo(newline === -1 ? source.length : newline);
    } else if (char === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);

      skipTo(close === -1 ? source.length : close + 2);
    } else if ((char === '"' || char === "'") && previous === 'a' && isInWord(source, index)) {
      index += 1;
    } else if (char === '"' || char === "'") {
      skipTo(findQuotedEnd(source, index));
      previous = 'a';
    } else if (char === '`') {
      index = scanTemplate(source, index, scan);
      previous = 'a';
    } else if (char === '/' && startsRegex(source, index, previous)) {
      skipTo(findRegexEnd(source, index));
      previous = 'a';
    } else if (/[\w$]/.test(char)) {
      let end = index;

      while (end < source.length && /[\w$]/.test(source[end] ?? '')) {
        end += 1;
      }

      previous = REGEX_KEYWORDS.has(source.slice(index, end)) ? '(' : 'a';
      index = end;
    } else {
      if (char === '{') {
        depth += 1;
      }

      if (char === '}') {
        if (inInterpolation && depth === 0) {
          return index + 1;
        }

        depth -= 1;
      }

      previous = char === ')' || char === ']' ? 'a' : char;
      index += 1;
    }
  }

  return index;
}

function scanTemplate(source: string, open: number, scan: Scan): number {
  const parts: Part[] = [];
  let index = open + 1;
  let segment = index;
  let skippedFrom = open;

  while (index < source.length) {
    const char = source[index];

    if (char === '\\') {
      index += 2;
    } else if (char === '`') {
      parts.push({ kind: 'text', start: segment, end: index });
      index += 1;

      break;
    } else if (char === '$' && source[index + 1] === '{') {
      parts.push({ kind: 'text', start: segment, end: index });
      scan.skipped.push({ start: skippedFrom, end: index + 2 });

      const close = scanExpression(source, index + 2, true, scan);

      parts.push({ kind: 'expression', start: index, end: close });
      index = close;
      segment = index;
      skippedFrom = Math.max(index - 1, 0);
    } else {
      index += 1;
    }
  }

  const end = Math.min(index, source.length);

  scan.skipped.push({ start: Math.min(skippedFrom, end), end });
  scan.templates.push({ start: open, end, parts });

  return end;
}

function isAfterUrlScheme(source: string, index: number): boolean {
  return URL_SCHEME.test(source.slice(Math.max(0, index - 7), index));
}

function isInWord(source: string, index: number): boolean {
  const before = source.slice(Math.max(0, index - 8), index);

  return WORD.test(before) && !WORD_BEFORE_STRING.test(before);
}

function startsRegex(source: string, index: number, previous: string): boolean {
  const closesTag = source[index - 1] === '<' || (previous === '}' && source[index + 1] === '>');

  return REGEX_AFTER.has(previous) && !closesTag;
}

function findQuotedEnd(source: string, open: number): number {
  const quote = source[open];
  let index = open + 1;

  while (index < source.length && source[index] !== quote && source[index] !== '\n') {
    index += source[index] === '\\' ? 2 : 1;
  }

  return index + 1;
}

function findRegexEnd(source: string, open: number): number {
  let index = open + 1;
  let inClass = false;

  while (index < source.length && source[index] !== '\n') {
    const char = source[index];

    if (char === '\\') {
      index += 1;
    } else if (char === '[') {
      inClass = true;
    } else if (char === ']') {
      inClass = false;
    } else if (char === '/' && !inClass) {
      index += 1;

      while (/[a-z]/i.test(source[index] ?? '')) {
        index += 1;
      }

      return index;
    }

    index += 1;
  }

  return index;
}
