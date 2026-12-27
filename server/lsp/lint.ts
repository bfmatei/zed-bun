import { buildDisableEdits } from './directive.ts';
import { parseToolFailure } from './failure.ts';
import type { ToolFailure } from './failure.ts';
import { SEVERITY } from './protocol.ts';
import type { CodeAction, Diagnostic, Range, TextEdit } from './protocol.ts';
import { isRecord } from './settings.ts';
import { createLineStarts, positionAt, rangesOverlap, wordEnd } from './text.ts';

export interface Fix {
  range: [number, number];
  text: string;
}

export interface LintMessage {
  ruleId: string | null;
  severity: number;
  message: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  fix?: Fix;
  suggestions: { desc: string; fix: Fix }[];
}

export interface LintReport {
  messages: LintMessage[];
  fixable: boolean;
  output: string | undefined;
}

export function buildProjectLintArgs(): string[] {
  return ['lint', '--no-script', '--no-warn-ignored', '--format', 'json'];
}

export function buildLintArgs(path: string, fixDryRun: boolean): string[] {
  return [
    'lint',
    '--no-script',
    '--no-warn-ignored',
    '--stdin',
    '--stdin-filename',
    path,
    '--format',
    'json',
    ...(fixDryRun ? ['--fix-dry-run'] : []),
  ];
}

export function parseLintOutput(stdout: string): LintReport | ToolFailure {
  const files = parseReport(stdout);

  if (!Array.isArray(files)) {
    return files;
  }

  const file: unknown = files[0];

  if (!isRecord(file)) {
    return { messages: [], fixable: false, output: undefined };
  }

  const fixable =
    Number(file['fixableErrorCount'] ?? 0) + Number(file['fixableWarningCount'] ?? 0) > 0;

  const output = typeof file['output'] === 'string' ? file['output'] : undefined;

  return { messages: readMessages(file), fixable, output };
}

export function parseProjectLintOutput(stdout: string): Map<string, LintMessage[]> | ToolFailure {
  const files = parseReport(stdout);

  if (!Array.isArray(files)) {
    return files;
  }

  const problems = new Map<string, LintMessage[]>();

  for (const file of files) {
    if (!isRecord(file) || typeof file['filePath'] !== 'string') {
      continue;
    }

    const messages = readMessages(file);

    if (messages.length > 0) {
      problems.set(file['filePath'], messages);
    }
  }

  return problems;
}

function parseReport(stdout: string): unknown[] | ToolFailure {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stdout);
  } catch {
    return parseToolFailure(stdout);
  }

  return Array.isArray(parsed) ? parsed : parseToolFailure(stdout);
}

function readMessages(file: Record<string, unknown>): LintMessage[] {
  return Array.isArray(file['messages']) ? file['messages'].flatMap(readMessage) : [];
}

export function buildLintDiagnostics(messages: LintMessage[], text: string): Diagnostic[] {
  if (messages.length === 0) {
    return [];
  }

  const starts = createLineStarts(text);

  return messages.map((message) => buildDiagnostic(message, rangeOf(message, text, starts)));
}

function buildDiagnostic(message: LintMessage, range: Range): Diagnostic {
  return {
    range,
    severity: message.severity === 2 ? SEVERITY.error : SEVERITY.warning,
    source: 'bun lint',
    message: message.message,
    ...(message.ruleId === null ? {} : { code: message.ruleId }),
  };
}

export function buildLintActions(
  messages: LintMessage[],
  text: string,
  uri: string,
  range: Range,
  disableRuleActions: boolean,
): CodeAction[] {
  if (messages.length === 0) {
    return [];
  }

  const starts = createLineStarts(text);
  const actions: CodeAction[] = [];

  const here = messages
    .map((message) => {
      const diagnosticRange = rangeOf(message, text, starts);
      const problem = { line: diagnosticRange.start.line, rule: message.ruleId ?? '' };

      return { message, diagnosticRange, problem };
    })
    .filter(({ diagnosticRange }) => rangesOverlap(diagnosticRange, range));

  const disableEdits = buildDisableEdits(
    uri,
    text,
    starts,
    here.map(({ problem }) => problem).filter(({ rule }) => disableRuleActions && rule !== ''),
  );

  for (const { message, diagnosticRange, problem } of here) {
    const diagnostics = [buildDiagnostic(message, diagnosticRange)];
    const rule = message.ruleId ?? 'bun lint';

    if (message.fix !== undefined) {
      actions.push({
        title: `Fix this ${rule} problem`,
        kind: 'quickfix',
        diagnostics,
        isPreferred: true,
        edit: { changes: { [uri]: [editOf(message.fix, starts)] } },
      });
    }

    for (const suggestion of message.suggestions) {
      actions.push({
        title: suggestion.desc,
        kind: 'quickfix',
        diagnostics,
        edit: { changes: { [uri]: [editOf(suggestion.fix, starts)] } },
      });
    }

    const disableEdit = disableEdits.get(problem);

    if (disableEdit !== undefined) {
      actions.push({
        title: `Disable ${problem.rule} for this line`,
        kind: 'quickfix',
        diagnostics,
        edit: { changes: { [uri]: [disableEdit] } },
      });
    }
  }

  return actions;
}

export function buildFixEverythingAction(
  uri: string,
  text: string,
  messages: LintMessage[],
): CodeAction | undefined {
  if (!messages.some((message) => message.fix === undefined && message.suggestions.length > 0)) {
    return undefined;
  }

  const fixes = messages
    .flatMap((message) => {
      const fix = message.fix ?? message.suggestions[0]?.fix;

      return fix === undefined ? [] : [fix];
    })
    .toSorted((a, b) => a.range[0] - b.range[0]);

  let output = '';
  let cursor = 0;

  for (const fix of fixes) {
    if (fix.range[0] < cursor) {
      continue;
    }

    output += text.slice(cursor, fix.range[0]) + fix.text;
    cursor = fix.range[1];
  }

  output += text.slice(cursor);

  if (output === text) {
    return undefined;
  }

  const starts = createLineStarts(text);
  const range = { start: positionAt(starts, 0), end: positionAt(starts, text.length) };

  return {
    title: 'Fix all bun lint problems, suggestions included',
    kind: 'quickfix',
    edit: { changes: { [uri]: [{ range, newText: output }] } },
  };
}

export function buildFixAllAction(
  uri: string,
  text: string,
  output: string | undefined,
): CodeAction | undefined {
  if (output === undefined || output === text) {
    return undefined;
  }

  const starts = createLineStarts(text);
  const range = { start: positionAt(starts, 0), end: positionAt(starts, text.length) };

  return {
    title: 'Fix all auto-fixable bun lint problems',
    kind: 'source.fixAll.bun',
    edit: { changes: { [uri]: [{ range, newText: output }] } },
  };
}

function rangeOf(message: LintMessage, text: string, starts: number[]): Range {
  const line = Math.max((message.line ?? 1) - 1, 0);
  const character = Math.max((message.column ?? 1) - 1, 0);
  const start = { line, character };

  if (message.endLine !== undefined && message.endColumn !== undefined) {
    return { start, end: { line: message.endLine - 1, character: message.endColumn - 1 } };
  }

  const offset = (starts[line] ?? 0) + character;

  return { start, end: positionAt(starts, wordEnd(text, offset)) };
}

function editOf(fix: Fix, starts: number[]): TextEdit {
  return {
    range: { start: positionAt(starts, fix.range[0]), end: positionAt(starts, fix.range[1]) },
    newText: fix.text,
  };
}

function readMessage(value: unknown): LintMessage[] {
  if (!isRecord(value) || typeof value['message'] !== 'string') {
    return [];
  }

  const fix = readFix(value['fix']);

  const suggestions = Array.isArray(value['suggestions'])
    ? value['suggestions'].flatMap((suggestion: unknown) => {
        if (!isRecord(suggestion)) {
          return [];
        }

        const suggestionFix = readFix(suggestion['fix']);

        const desc =
          typeof suggestion['desc'] === 'string' ? suggestion['desc'] : 'Apply the suggestion';

        return suggestionFix === undefined ? [] : [{ desc, fix: suggestionFix }];
      })
    : [];

  return [
    {
      ruleId: typeof value['ruleId'] === 'string' ? value['ruleId'] : null,
      severity: value['severity'] === 2 ? 2 : 1,
      message: value['message'],
      ...numberField(value, 'line'),
      ...numberField(value, 'column'),
      ...numberField(value, 'endLine'),
      ...numberField(value, 'endColumn'),
      ...(fix === undefined ? {} : { fix }),
      suggestions,
    },
  ];
}

function readFix(value: unknown): Fix | undefined {
  if (!isRecord(value) || typeof value['text'] !== 'string') {
    return undefined;
  }

  const range = value['range'];

  if (!Array.isArray(range) || typeof range[0] !== 'number' || typeof range[1] !== 'number') {
    return undefined;
  }

  return { range: [range[0], range[1]], text: value['text'] };
}

function numberField(value: Record<string, unknown>, key: string): Record<string, number> {
  const field = value[key];

  return typeof field === 'number' ? { [key]: field } : {};
}
