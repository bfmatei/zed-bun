import type { TextEdit } from './protocol.ts';
import { positionAt } from './text.ts';

export interface Problem {
  line: number;
  rule: string;
}

interface Comment {
  problem: Problem;
  offset: number;
  write: (rule: string) => string;
}

interface Directive {
  rules: string[];
  end: number;
}

type Print = (source: string) => string | undefined;

const DIRECTIVE = 'eslint-disable-next-line';
const LINE_DIRECTIVE = /\/\/[ \t]*(?:eslint|oxlint)-disable-next-line(?=\s|$)(.*)$/;
const BLOCK_DIRECTIVE = /^\s*(?:eslint|oxlint)-disable-next-line(?=\s|$)([\s\S]*)$/;
const BLOCK_END = /\*\/[ \t]*\}?[ \t]*$/;
const DESCRIPTION = /\s-{2,}\s/;
const MACRO = /(["'])macro(?=["':])/g;
const MARK = /zed-bun-mark-(\d+);/g;

export function buildDisableEdits(
  uri: string,
  text: string,
  starts: number[],
  problems: Problem[],
): Map<Problem, TextEdit> {
  const above = new Map(problems.map(({ line }) => [line, readDirective(text, starts, line)]));

  const open = problems.filter(({ line, rule }) => {
    const rules = above.get(line)?.rules;

    return rules === undefined || (rules.length > 0 && !rules.includes(rule));
  });

  if (open.length === 0) {
    return new Map();
  }

  const source = text.replaceAll(MACRO, '$1macr_');
  const print = createPrinter(uri);
  const placed = new Map<Problem, TextEdit>();

  for (const form of [joinDirective, writeLine, writeJsx]) {
    const comments = open
      .filter((problem) => !placed.has(problem))
      .flatMap((problem) =>
        form(problem, text, starts[problem.line] ?? 0, above.get(problem.line)),
      );

    for (const { problem, offset, write } of keepHarmless(comments, source, print)) {
      const start = positionAt(starts, offset);

      placed.set(problem, { range: { start, end: start }, newText: write(problem.rule) });
    }
  }

  return placed;
}

function joinDirective(
  problem: Problem,
  _text: string,
  _offset: number,
  directive: Directive | undefined,
): Comment[] {
  return directive === undefined
    ? []
    : [{ problem, offset: directive.end, write: (rule) => `, ${rule}` }];
}

function writeLine(problem: Problem, text: string, offset: number): Comment[] {
  const indent = readIndent(text, offset);

  return [{ problem, offset, write: (rule) => `${indent}// ${DIRECTIVE} ${rule}\n` }];
}

function writeJsx(problem: Problem, text: string, offset: number): Comment[] {
  const before = text.slice(0, offset).trimEnd().at(-1) ?? '';
  const after = text.slice(offset).trimStart().at(0) ?? '';
  const indent = readIndent(text, offset);

  return '>}'.includes(before) || '<{'.includes(after)
    ? [{ problem, offset, write: (rule) => `${indent}{/* ${DIRECTIVE} ${rule} */}\n` }]
    : [];
}

function readIndent(text: string, offset: number): string {
  const indent = /[ \t]*/y;

  indent.lastIndex = offset;

  return indent.exec(text)?.[0] ?? '';
}

function keepHarmless(comments: Comment[], source: string, print: Print): Comment[] {
  const program = comments.length === 0 ? undefined : print(source);

  function keep(tried: Comment[]): Comment[] {
    if (tried.length === 0 || program === undefined) {
      return [];
    }

    if (print(insertAll(source, tried, ({ problem }) => problem.rule)) === program) {
      return tried;
    }

    if (tried.length === 1) {
      return [];
    }

    const unread = dropRead(tried, source, print);

    if (unread.length < tried.length) {
      return keep(unread);
    }

    const half = Math.floor(tried.length / 2);

    return [...keep(tried.slice(0, half)), ...keep(tried.slice(half))];
  }

  return keep(comments);
}

function dropRead(comments: Comment[], source: string, print: Print): Comment[] {
  const marked = print(insertAll(source, comments, (_, index) => `zed-bun-mark-${index};`));
  const read = new Set([...(marked ?? '').matchAll(MARK)].map((mark) => Number(mark[1])));

  return comments.filter((_, index) => !read.has(index));
}

function insertAll(
  source: string,
  comments: Comment[],
  ruleOf: (comment: Comment, index: number) => string,
): string {
  const insertions = comments
    .map((comment, index) => ({
      offset: comment.offset,
      text: comment.write(ruleOf(comment, index)),
    }))
    .toSorted((a, b) => a.offset - b.offset);

  const parts: string[] = [];
  let cursor = 0;

  for (const { offset, text } of insertions) {
    parts.push(source.slice(cursor, offset), text);
    cursor = offset;
  }

  parts.push(source.slice(cursor));

  return parts.join('');
}

function createPrinter(uri: string): Print {
  const extension = /\.[cm]?([jt]s)(x?)$/.exec(uri);

  const options: Bun.TranspilerOptions = {
    loader: extension?.[1] === 'ts' ? (extension[2] === 'x' ? 'tsx' : 'ts') : 'jsx',
    target: 'bun',
    deadCodeElimination: false,
    trimUnusedImports: false,
  };

  Reflect.set(options, 'macro', false);

  const transpiler = new Bun.Transpiler(options);

  return (source) => {
    try {
      return transpiler.transformSync(source);
    } catch {
      return undefined;
    }
  };
}

function readDirective(text: string, starts: number[], line: number): Directive | undefined {
  if (line === 0) {
    return undefined;
  }

  const start = starts[line - 1] ?? 0;
  const above = text.slice(start, starts[line]).trimEnd();
  const comment = LINE_DIRECTIVE.exec(above);

  if (comment !== null) {
    return readRules(comment[1] ?? '', start + above.length);
  }

  const close = BLOCK_END.exec(above);

  if (close === null) {
    return undefined;
  }

  const end = start + close.index;
  const block = BLOCK_DIRECTIVE.exec(text.slice(text.lastIndexOf('/*', end - 1) + 2, end));

  return block === null ? undefined : readRules(block[1] ?? '', end);
}

function readRules(body: string, end: number): Directive {
  const list = (body.split(DESCRIPTION)[0] ?? '').trimEnd();

  return {
    rules: list
      .split(',')
      .map((rule) => rule.trim())
      .filter((rule) => rule !== ''),
    end: end - body.length + list.length,
  };
}
