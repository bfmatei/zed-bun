import { isAbsolute, resolve } from 'node:path';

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

const TEST_CALL =
  /\b(?:test|it)(?:\.(?:only|skip|todo|failing|concurrent|serial|if\([^)]*\)))*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

const SUITE_CALL =
  /\bdescribe(?:\.(?:only|skip|todo|concurrent|serial|if\([^)]*\)|each\([^)]*\)))*\s*\(/g;

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const LITERAL_NAME = /^\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/;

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

export function findTestLines(
  text: string,
  line: number,
): { first: number; last: number } | undefined {
  const starts = [0];

  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\n') {
      starts.push(index + 1);
    }
  }

  const lineStart = starts[line - 1];

  if (lineStart === undefined) {
    return undefined;
  }

  const lineEnd = starts[line] ?? text.length;

  for (const match of text.matchAll(TEST_CALL)) {
    if (match.index < lineStart) {
      continue;
    }

    if (match.index >= lineEnd) {
      return undefined;
    }

    const name = match[2] ?? '';
    const open = match.index + match[0].lastIndexOf('(', match[0].length - name.length - 2);
    const close = closingParen(text, open);
    const last = starts.findLastIndex((start) => start <= close) + 1;

    return { first: line, last };
  }

  return undefined;
}

export function findTestScope(text: string, offset: number): TestScope {
  const suites: (string | undefined)[] = [];

  for (const match of text.matchAll(SUITE_CALL)) {
    if (match.index > offset) {
      break;
    }

    const open = match.index + match[0].length - 1;

    if (closingParen(text, open) < offset) {
      continue;
    }

    const literal = LITERAL_NAME.exec(text.slice(open + 1));
    const name = literal?.[2];

    const formatted =
      match[0].includes('.each') || (literal?.[1] === '`' && name?.includes('${') === true);

    suites.push(name === undefined || formatted ? undefined : name.replaceAll(/\\(.)/g, '$1'));
  }

  let test: string | undefined;

  for (const match of text.matchAll(TEST_CALL)) {
    if (match.index > offset) {
      break;
    }

    const name = match[2] ?? '';

    if (match[1] === '`' && name.includes('${')) {
      continue;
    }

    const open = match.index + match[0].lastIndexOf('(', match[0].length - name.length - 2);

    if (closingParen(text, open) >= offset) {
      test = name.replaceAll(/\\(.)/g, '$1');
    }
  }

  const named = suites.every((suite): suite is string => suite !== undefined);

  return { suites: named ? suites : undefined, inSuite: suites.length > 0, test };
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

function closingParen(text: string, open: number): number {
  let depth = 0;
  let index = open;

  while (index < text.length) {
    const char = text[index];

    if (char === '"' || char === "'" || char === '`') {
      index += 1;

      while (index < text.length && text[index] !== char) {
        index += text[index] === '\\' ? 2 : 1;
      }
    } else if (char === '/' && text[index + 1] === '/') {
      index = text.indexOf('\n', index);

      if (index === -1) {
        return text.length;
      }
    } else if (char === '/' && text[index + 1] === '*') {
      index = text.indexOf('*/', index + 2);

      if (index === -1) {
        return text.length;
      }

      index += 1;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }

    index += 1;
  }

  return text.length;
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
