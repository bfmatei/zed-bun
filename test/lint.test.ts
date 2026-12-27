import { expect, test } from 'bun:test';

import {
  buildFixAllAction,
  buildFixEverythingAction,
  buildLintActions,
  buildLintDiagnostics,
  parseLintOutput,
} from '../server/lsp/lint.ts';
import type { LintMessage } from '../server/lsp/lint.ts';

import { HAS_LINT } from './helpers/lsp.ts';

const TEXT = "const s = '\u{1F600}\u{1F600}';\n  export const t = s == 'x';\n";

const REPORT = JSON.stringify([
  {
    messages: [
      {
        ruleId: 'eqeqeq',
        severity: 2,
        message: "Expected '===' and instead saw '=='.",
        line: 2,
        column: 22,
        endLine: 2,
        endColumn: 24,
        suggestions: [
          { desc: "Use '===' instead of '=='.", fix: { range: [39, 41], text: '===' } },
        ],
      },
    ],
    fixableErrorCount: 0,
    fixableWarningCount: 0,
  },
]);

function readMessages(): LintMessage[] {
  const report = parseLintOutput(REPORT);

  if ('failure' in report) {
    throw new Error(report.failure);
  }

  return report.messages;
}

test('a report becomes diagnostics at the columns bun lint gave', () => {
  expect(buildLintDiagnostics(readMessages(), TEXT)).toEqual([
    {
      range: { start: { line: 1, character: 21 }, end: { line: 1, character: 23 } },
      severity: 1,
      source: 'bun lint',
      message: "Expected '===' and instead saw '=='.",
      code: 'eqeqeq',
    },
  ]);
});

test.skipIf(!HAS_LINT)(
  'a suggestion and the disable comment are offered where the problem is',
  () => {
    const range = { start: { line: 1, character: 22 }, end: { line: 1, character: 22 } };
    const actions = buildLintActions(readMessages(), TEXT, 'file:///a.ts', range, true);

    expect(actions.map((action) => [action.title, action.edit?.changes?.['file:///a.ts']])).toEqual(
      [
        [
          "Use '===' instead of '=='.",
          [
            {
              range: { start: { line: 1, character: 21 }, end: { line: 1, character: 23 } },
              newText: '===',
            },
          ],
        ],
        [
          'Disable eqeqeq for this line',
          [
            {
              range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } },
              newText: '  // eslint-disable-next-line eqeqeq\n',
            },
          ],
        ],
      ],
    );
  },
);

test.skipIf(!HAS_LINT)(
  'actions across a selection keep the published diagnostics, including inferred ends',
  () => {
    const messages = [
      { ruleId: 'first', severity: 1, line: 1, column: 7, message: 'First', suggestions: [] },
      ...readMessages(),
    ];

    const range = { start: { line: 0, character: 0 }, end: { line: 1, character: 24 } };
    const actions = buildLintActions(messages, TEXT, 'file:///a.ts', range, true);
    const [first, second] = buildLintDiagnostics(messages, TEXT);

    expect(actions.map((action) => action.diagnostics?.[0])).toEqual([first, second, second]);
  },
);

test('nothing is offered away from the problem, nor the disable comment when it is off', () => {
  const elsewhere = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };

  expect(buildLintActions(readMessages(), TEXT, 'file:///a.ts', elsewhere, true)).toEqual([]);

  const here = { start: { line: 1, character: 22 }, end: { line: 1, character: 22 } };

  const titles = buildLintActions(readMessages(), TEXT, 'file:///a.ts', here, false).map(
    (action) => action.title,
  );

  expect(titles).toEqual(["Use '===' instead of '=='."]);
});

test('fix all replaces the whole text, and only when it changes something', () => {
  expect(buildFixAllAction('file:///a.ts', 'let a;\n', 'let a;\n')).toEqual(undefined);

  expect(buildFixAllAction('file:///a.ts', 'a\nb', 'c')?.edit).toEqual({
    changes: {
      'file:///a.ts': [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 1, character: 1 } },
          newText: 'c',
        },
      ],
    },
  });
});

test('output that is not a report is a failure, with the place it names', () => {
  const output =
    "1 | [lint\n         ^\nerror: Expected ']' to close a table header\n    at bunfig.toml:1:6\n";

  expect(parseLintOutput(output)).toEqual({
    failure: "error: Expected ']' to close a table header",
    path: 'bunfig.toml',
    line: 1,
    column: 6,
  });
});

test('fix everything applies the fixes and the first suggestion of each problem that has only one', () => {
  const text = 'let count = 1;\nexport const same = count == 2;\n';

  const messages = [
    {
      ruleId: 'prefer-const',
      severity: 2,
      message: 'Use const.',
      line: 1,
      column: 1,
      fix: { range: [0, 3] as [number, number], text: 'const' },
      suggestions: [],
    },
    {
      ruleId: 'eqeqeq',
      severity: 2,
      message: 'Use ===.',
      line: 2,
      column: 26,
      suggestions: [
        { desc: 'Use ===.', fix: { range: [41, 43] as [number, number], text: '===' } },
      ],
    },
  ];

  const action = buildFixEverythingAction('file:///a.ts', text, messages);

  expect([
    action?.title,
    action?.kind,
    action?.edit?.changes?.['file:///a.ts']?.[0]?.newText,
  ]).toEqual([
    'Fix all bun lint problems, suggestions included',
    'quickfix',
    'const count = 1;\nexport const same = count === 2;\n',
  ]);

  expect(buildFixEverythingAction('file:///a.ts', text, messages.slice(0, 1))).toEqual(undefined);
});
