import { relative } from 'node:path';

import { findTestCalls, findTestLines } from './tests.ts';
import type { TestCalls, TestCase, TestReport } from './tests.ts';

const MAX_CODE_LINES = 40;
const BEFORE_FAILURE = 12;
const AFTER_FAILURE = 3;

export interface ReportContext {
  label: string;
  root: string;
  testPath: string;
  ranAt: Date;
  name: string | undefined;
  source: string;
}

export function formatTestReport(report: TestReport, context: ReportContext): string {
  const cases =
    context.name === undefined
      ? report.cases
      : report.cases.filter((test) => test.status !== 'skipped');

  const seconds = cases.reduce((total, test) => total + test.seconds, 0);

  const counts = [
    `${report.passed} passed`,
    `${report.failed} failed`,
    ...(context.name === undefined && report.skipped > 0 ? [`${report.skipped} skipped`] : []),
  ];

  const lines = [
    `# ${context.label}`,
    '',
    `**${counts.join(', ')}** in ${formatDuration(seconds)}, at ${formatTime(context.ranAt)}.`,
    '',
    '| Test | Result | Time |',
    '| --- | --- | --- |',
    ...cases.map(
      (test) =>
        `| ${escapeCell(formatName(test))} | ${formatStatus(test)} | ${formatDuration(test.seconds)} |`,
    ),
  ];

  const failed = cases.filter((test) => test.failure !== undefined);

  if (failed.length === 0) {
    return `${lines.join('\n')}\n`;
  }

  const calls = findTestCalls(context.source);

  lines.push('', '## Failures');

  for (const test of failed) {
    const failure = test.failure;

    if (failure === undefined) {
      continue;
    }

    const place = `${relative(context.root, context.testPath)}:${failure.line}:${failure.column}`;

    lines.push(
      '',
      `### ${formatName(test)}`,
      '',
      `[${place}](${encodePath(context.testPath)}:${failure.line}:${failure.column})`,
      '',
      ...formatFence('diff', formatDiff(failure.message)),
      ...formatCode(context, calls, test.line, failure.line),
    );
  }

  return `${lines.join('\n')}\n`;
}

function formatCode(
  context: ReportContext,
  calls: TestCalls,
  line: number,
  failedLine: number,
): string[] {
  const range = findTestLines(context.source, calls, line);

  if (range === undefined) {
    return [];
  }

  const lines = context.source.split('\n');
  const numbers = selectLines(range.first, range.last, failedLine);
  const shown = numbers.filter((number) => number > 0).map((number) => lines[number - 1] ?? '');

  const indent = Math.min(
    ...shown.filter((text) => text.trim() !== '').map((text) => /^\s*/.exec(text)?.[0].length ?? 0),
  );

  const cut = Number.isFinite(indent) ? indent : 0;

  const code = numbers.map((number) => {
    if (number === 0) {
      return '// ...';
    }

    const text = (lines[number - 1] ?? '').slice(cut);

    return number === failedLine ? `${text} // failed here` : text;
  });

  return [
    '',
    '<details>',
    '<summary>Code</summary>',
    '',
    ...formatFence(languageOf(context.testPath), code.join('\n')),
    '',
    '</details>',
  ];
}

function selectLines(first: number, last: number, failedLine: number): number[] {
  const all = Array.from({ length: last - first + 1 }, (_, index) => first + index);

  if (all.length <= MAX_CODE_LINES) {
    return all;
  }

  const centre = failedLine >= first && failedLine <= last ? failedLine : first + MAX_CODE_LINES;
  const from = Math.max(first + 1, centre - BEFORE_FAILURE);
  const to = Math.min(last, centre + AFTER_FAILURE);

  return [
    first,
    ...(from > first + 1 ? [0] : []),
    ...all.filter((number) => number >= from && number <= to),
    ...(to < last ? [0] : []),
  ];
}

function languageOf(path: string): string {
  if (path.endsWith('.tsx')) {
    return 'tsx';
  }

  if (path.endsWith('.jsx')) {
    return 'jsx';
  }

  return /\.[cm]?ts$/.test(path) ? 'ts' : 'js';
}

export function formatRunFailure(context: ReportContext, output: string): string {
  const tail = output.trim().split('\n').slice(-60).join('\n');

  return [
    `# ${context.label}`,
    '',
    `**Could not run**, at ${formatTime(context.ranAt)}.`,
    '',
    ...formatFence('text', tail),
    '',
  ].join('\n');
}

function encodePath(path: string): string {
  return encodeURI(path).replaceAll(/[#?()]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
}

function formatDiff(message: string): string {
  if (/^(@@|- Expected|\+ Received)/m.test(message)) {
    return message;
  }

  return message
    .split('\n')
    .map((line) =>
      line.startsWith('Expected') ? `- ${line}` : line.startsWith('Received') ? `+ ${line}` : line,
    )
    .join('\n');
}

function formatFence(language: string, text: string): string[] {
  const fence = text.includes('```') ? '~~~' : '```';

  return [`${fence}${language}`, text, fence];
}

function formatName(test: TestCase): string {
  return [...test.suites, test.name].join(' > ');
}

function formatStatus(test: TestCase): string {
  return test.status === 'failed' ? '**failed**' : test.status;
}

function formatDuration(seconds: number): string {
  const milliseconds = seconds * 1000;

  return milliseconds >= 1000
    ? `${(milliseconds / 1000).toFixed(2)} s`
    : `${milliseconds.toFixed(2)} ms`;
}

function formatTime(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

function escapeCell(text: string): string {
  return text.replaceAll('|', String.raw`\|`).replaceAll('\n', ' ');
}
