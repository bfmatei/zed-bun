import { isAbsolute, resolve } from 'node:path';

import { maskCode } from './code.ts';
import type { MaskedCode } from './code.ts';
import { createLineStarts } from './text.ts';

export interface TestFailure {
  line: number;
  column: number;
  name: string;
  message: string;
}

export interface Selection {
  names: string[];
  block: boolean;
}

export interface TestScope {
  suites: string[] | undefined;
  inSuite: boolean;
  test: string | undefined;
}

export interface TestCall {
  start: number;
  close: number;
  name: string | undefined;
}

export interface TestCalls {
  tests: TestCall[];
  suites: TestCall[];
}

export interface TestCase {
  name: string;
  suites: string[];
  status: 'passed' | 'failed' | 'skipped';
  seconds: number;
  line: number;
  failure: TestFailure | undefined;
}

export interface TestReport {
  passed: number;
  failed: number;
  skipped: number;
  failures: TestFailure[];
  ran: string[];
  cases: TestCase[];
}

export const TEST_FILE = /[._](test|spec)\.[cm]?[jt]sx?$/;

const TAG = /<(\/?)(testsuite|testcase)\b([^>]*?)(\/?)>/g;
const ATTRIBUTE = /([\w:-]+)="([^"]*)"/g;
const FAILURE = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/;
const FRAME = /\(?((?:\/|\.{1,2}\/)?[^\s():]+):(\d+):(\d+)\)?/g;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const LITERAL_NAME = /^\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1\s*[,)]/;
const TEST = /(?<![\w$.])(?:test|it)(?![\w$])/g;
const SUITE = /(?<![\w$.])describe(?![\w$])/g;
const MODIFIER = /^\.\s*[\w$]+/;
const FORMATS_NAME = /\.\s*(?:each|for)$/;
const MODIFIER_LENGTH = 64;

export function buildTestArgs(path: string, reportPath: string, selection?: Selection): string[] {
  const pattern =
    selection === undefined
      ? []
      : [
          '--test-name-pattern',
          `^${selection.names.map((name) => name.replace(REGEX_SPECIAL, String.raw`\$&`)).join(' ')}${selection.block ? ' ' : '$'}`,
        ];

  return ['test', path, ...pattern, '--reporter=junit', `--reporter-outfile=${reportPath}`];
}

export function formatSelection(selection: Selection): string {
  return selection.names.join(' > ');
}

export function findTestCalls(text: string): TestCalls {
  const masked = maskCode(text);

  return { tests: readCalls(text, masked, TEST), suites: readCalls(text, masked, SUITE) };
}

export function findTestLines(
  text: string,
  { tests }: TestCalls,
  line: number,
): { first: number; last: number } | undefined {
  const starts = createLineStarts(text);
  const lineStart = starts[line - 1];

  if (lineStart === undefined) {
    return undefined;
  }

  const lineEnd = starts[line] ?? text.length;

  const call =
    tests.find(({ start }) => start >= lineStart && start < lineEnd) ??
    tests.findLast(({ start, close }) => start < lineStart && close >= lineStart);

  return call === undefined
    ? undefined
    : {
        first: starts.findLastIndex((start) => start <= call.start) + 1,
        last: starts.findLastIndex((start) => start <= call.close) + 1,
      };
}

export function findTestScope(text: string, offset: number): TestScope {
  const calls = findTestCalls(text);
  const isAround = ({ start, close }: TestCall): boolean => start <= offset && close >= offset;
  const suites = calls.suites.filter(isAround).map(({ name }) => name);
  const named = suites.every((suite): suite is string => suite !== undefined);

  return {
    suites: named ? suites : undefined,
    inSuite: suites.length > 0,
    test: calls.tests.findLast(isAround)?.name,
  };
}

function readCalls(text: string, masked: MaskedCode, functions: RegExp): TestCall[] {
  return [...masked.code.matchAll(functions)].flatMap((match) => {
    const call = readCall(text, masked, match.index, match.index + match[0].length);

    return call === undefined ? [] : [call];
  });
}

function readCall(
  text: string,
  { code, templateEnds }: MaskedCode,
  start: number,
  end: number,
): TestCall | undefined {
  let index = end;
  let formatted = false;

  while (index < code.length) {
    const char = code[index] ?? '';

    if (/\s/.test(char)) {
      index = templateEnds.get(index) ?? index + 1;
    } else if (char === '.') {
      const modifier = MODIFIER.exec(code.slice(index, index + MODIFIER_LENGTH))?.[0] ?? char;

      formatted ||= FORMATS_NAME.test(modifier);
      index += modifier.length;
    } else if (char === '<') {
      index = findClose(code, index, '<', '>') + 1;
    } else if (char === '(') {
      const close = findClose(code, index, '(', ')');

      if (!isCalledAgain(code, close + 1)) {
        return { start, close, name: formatted ? undefined : readName(text.slice(index + 1)) };
      }

      index = close + 1;
    } else {
      return undefined;
    }
  }

  return undefined;
}

function isCalledAgain(code: string, index: number): boolean {
  let next = index;

  while (/\s/.test(code[next] ?? '')) {
    next += 1;
  }

  return code[next] === '(';
}

function findClose(code: string, open: number, opening: string, closing: string): number {
  let depth = 0;

  for (let index = open; index < code.length; index++) {
    const char = code[index];

    if (char === opening) {
      depth += 1;
    } else if (char === closing && !(closing === '>' && code[index - 1] === '=')) {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }
  }

  return code.length;
}

function readName(argument: string): string | undefined {
  const literal = LITERAL_NAME.exec(argument);
  const name = literal?.[2];

  return literal?.[1] === '`' && name?.includes('${') === true
    ? undefined
    : name?.replaceAll(/\\(.)/g, '$1');
}

export function parseJunit(xml: string, root: string, testPath: string): TestReport {
  const report: TestReport = { passed: 0, failed: 0, skipped: 0, failures: [], ran: [], cases: [] };
  const suites: string[] = [];

  for (const tag of xml.matchAll(TAG)) {
    const [tagText, closing, kind, attributeText = '', selfClosing] = tag;
    const attributes = readAttributes(attributeText);

    if (kind === 'testsuite') {
      if (closing === '/') {
        suites.pop();
      } else if (selfClosing !== '/') {
        suites.push(attributes['name'] ?? '');
      }

      continue;
    }

    if (closing === '/') {
      continue;
    }

    const bodyStart = tag.index + tagText.length;
    const bodyEnd = selfClosing === '/' ? bodyStart : xml.indexOf('</testcase>', bodyStart);
    const body = xml.slice(bodyStart, bodyEnd === -1 ? xml.length : bodyEnd);
    const name = attributes['name'] ?? 'test';
    const seconds = Number(attributes['time'] ?? 0);

    const base = {
      name,
      suites: suites.slice(1),
      seconds: Number.isFinite(seconds) ? seconds : 0,
      line: Number(attributes['line'] ?? 0),
    };

    if (/<skipped\b/.test(body)) {
      report.skipped += 1;
      report.cases.push({ ...base, status: 'skipped', failure: undefined });

      continue;
    }

    const whole = [...base.suites, name].join(' > ');

    report.ran.push(whole);

    const failure = FAILURE.exec(body);

    if (failure === null) {
      report.passed += 1;
      report.cases.push({ ...base, status: 'passed', failure: undefined });

      continue;
    }

    report.failed += 1;

    const details = decodeEntities(failure[3] ?? '');
    const message = (readAttributes(failure[2] ?? '')['message'] ?? details).trim();
    const frame = findFrame(details, root, testPath);

    const found: TestFailure = {
      line: frame?.line ?? Number(attributes['line'] ?? 1),
      column: frame?.column ?? 1,
      name: whole,
      message: message === '' ? 'The test failed' : message,
    };

    report.failures.push(found);
    report.cases.push({ ...base, status: 'failed', failure: found });
  }

  return report;
}

function findFrame(
  details: string,
  root: string,
  testPath: string,
): { line: number; column: number } | undefined {
  for (const [, path = '', line, column] of details.matchAll(FRAME)) {
    const absolute = isAbsolute(path) ? path : resolve(root, path);

    if (absolute === testPath) {
      return { line: Number(line), column: Number(column) };
    }
  }

  return undefined;
}

function readAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};

  for (const [, name = '', value = ''] of text.matchAll(ATTRIBUTE)) {
    attributes[name] = decodeEntities(value);
  }

  return attributes;
}

function decodeEntities(text: string): string {
  return text.replaceAll(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (/^#x/i.test(name)) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    }

    if (name.startsWith('#')) {
      return String.fromCodePoint(Number(name.slice(1)));
    }

    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}
