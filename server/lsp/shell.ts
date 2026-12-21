import { createLineStarts, positionAt } from './text.ts';

export const TOKEN_TYPES = [
  'function',
  'parameter',
  'string',
  'variable',
  'operator',
  'number',
] as const;

export type TokenType = (typeof TOKEN_TYPES)[number];

export interface ShellToken {
  start: number;
  end: number;
  type: TokenType;
}

interface Part {
  kind: 'text' | 'expression';
  start: number;
  end: number;
}

const SHELL_TAG = /(?:^|[^\w$.\])])(?:Bun\s*\.\s*)?\$\s*$/;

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

const OPERATOR = /^(?:\|\||&&|\|&|\d*>>|\d*>&\d*|&>>|&>|\d*>|\d*<|[|;&()])/;
const COMMAND_STARTS = new Set(['|', '||', '&&', '|&', ';', '&', '(']);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const NUMBER = /^\d+(?:\.\d+)?$/;
const WORD_END = /[\s|&;()<>'"]/;

export function findShellTokens(source: string): ShellToken[] {
  const tokens: ShellToken[] = [];

  for (const parts of findShellTemplates(source)) {
    tokens.push(...tokenizeShell(source, parts));
  }

  return tokens.toSorted((a, b) => a.start - b.start);
}

export function encodeTokens(text: string, tokens: ShellToken[]): number[] {
  const starts = createLineStarts(text);
  const data: number[] = [];
  let line = 0;
  let character = 0;

  for (const token of tokens) {
    let start = token.start;

    while (start < token.end) {
      const newline = text.indexOf('\n', start);
      const end = newline === -1 || newline >= token.end ? token.end : newline;
      const position = positionAt(starts, start);

      if (end > start) {
        data.push(
          position.line - line,
          position.line === line ? position.character - character : position.character,
          end - start,
          TOKEN_TYPES.indexOf(token.type),
          0,
        );

        line = position.line;
        character = position.character;
      }

      start = end + 1;
    }
  }

  return data;
}

export function findShellTemplates(source: string): Part[][] {
  const templates: Part[][] = [];

  scanCode(source, 0, false, templates);

  return templates;
}

function scanCode(
  source: string,
  start: number,
  inInterpolation: boolean,
  templates: Part[][],
): number {
  let index = start;
  let depth = 0;
  let previous = '';

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (/\s/.test(char)) {
      index += 1;
    } else if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', index);

      index = newline === -1 ? source.length : newline;
    } else if (char === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);

      index = close === -1 ? source.length : close + 2;
    } else if (char === '"' || char === "'") {
      index = skipQuoted(source, index);
      previous = 'a';
    } else if (char === '`') {
      const shell = SHELL_TAG.test(source.slice(Math.max(0, index - 40), index));

      index = scanTemplate(source, index, shell, templates);
      previous = 'a';
    } else if (char === '/' && REGEX_AFTER.has(previous)) {
      index = skipRegex(source, index);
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

function scanTemplate(source: string, open: number, shell: boolean, templates: Part[][]): number {
  const parts: Part[] = [];
  let index = open + 1;
  let segment = index;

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

      const close = scanCode(source, index + 2, true, templates);

      parts.push({ kind: 'expression', start: index, end: close });
      index = close;
      segment = index;
    } else {
      index += 1;
    }
  }

  if (shell) {
    templates.push(parts.filter((part) => part.end > part.start));
  }

  return index;
}

function skipQuoted(source: string, open: number): number {
  const quote = source[open];
  let index = open + 1;

  while (index < source.length && source[index] !== quote && source[index] !== '\n') {
    index += source[index] === '\\' ? 2 : 1;
  }

  return index + 1;
}

function skipRegex(source: string, open: number): number {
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

function tokenizeShell(source: string, parts: Part[]): ShellToken[] {
  const tokens: ShellToken[] = [];
  let atCommand = true;
  let quote: string | undefined;

  for (const part of parts) {
    if (part.kind === 'expression') {
      if (quote === undefined) {
        atCommand = false;
      }

      continue;
    }

    let index = part.start;

    if (quote !== undefined) {
      const close = source.indexOf(quote, index);
      const end = close === -1 || close >= part.end ? part.end : close + 1;

      tokens.push({ start: index, end, type: 'string' });

      if (end === part.end && close !== end - 1) {
        continue;
      }

      quote = undefined;
      index = end;
    }

    while (index < part.end) {
      const char = source[index] ?? '';
      const rest = source.slice(index, part.end);

      if (char === '\n') {
        atCommand = true;
        index += 1;
      } else if (/\s/.test(char)) {
        index += 1;
      } else if (char === '"' || char === "'") {
        const close = source.indexOf(char, index + 1);
        const end = close === -1 || close >= part.end ? part.end : close + 1;

        tokens.push({ start: index, end, type: 'string' });

        if (close === -1 || close >= part.end) {
          quote = char;
        }

        atCommand = false;
        index = end;
      } else if (OPERATOR.test(rest)) {
        const operator = OPERATOR.exec(rest)?.[0] ?? char;

        tokens.push({ start: index, end: index + operator.length, type: 'operator' });

        if (COMMAND_STARTS.has(operator)) {
          atCommand = true;
        }

        index += operator.length;
      } else if (char === '$' && /[\w?#@*!]/.test(source[index + 1] ?? '')) {
        let end = index + 2;

        while (end < part.end && /\w/.test(source[end] ?? '')) {
          end += 1;
        }

        tokens.push({ start: index, end, type: 'variable' });
        atCommand = false;
        index = end;
      } else {
        let end = index;

        while (end < part.end && !WORD_END.test(source[end] ?? '')) {
          end += source[end] === '\\' ? 2 : 1;
        }

        end = Math.min(end, part.end);

        const word = source.slice(index, end);

        if (atCommand && ASSIGNMENT.test(word)) {
          tokens.push({ start: index, end: index + word.indexOf('='), type: 'variable' });
        } else if (atCommand) {
          tokens.push({ start: index, end, type: 'function' });
          atCommand = false;
        } else if (word.startsWith('-')) {
          tokens.push({ start: index, end, type: 'parameter' });
        } else if (NUMBER.test(word)) {
          tokens.push({ start: index, end, type: 'number' });
        }

        index = Math.max(end, index + 1);
      }
    }
  }

  return tokens;
}
