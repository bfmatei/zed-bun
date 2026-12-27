import { scanCode } from './code.ts';
import type { Part } from './code.ts';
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

const SHELL_TAG = /(?:^|[^\w$.\])])(?:Bun\s*\.\s*)?\$\s*$/;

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

function findShellTemplates(source: string): Part[][] {
  return scanCode(source)
    .templates.filter(({ start }) => SHELL_TAG.test(source.slice(Math.max(0, start - 40), start)))
    .map(({ parts }) => parts.filter((part) => part.end > part.start));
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
