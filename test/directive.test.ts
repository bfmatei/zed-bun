import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDisableEdits } from '../server/lsp/directive.ts';
import { buildLintActions, buildLintArgs, parseLintOutput } from '../server/lsp/lint.ts';
import type { LintMessage } from '../server/lsp/lint.ts';
import type { TextEdit } from '../server/lsp/protocol.ts';
import { runBun } from '../server/lsp/run.ts';
import { createLineStarts, offsetAt } from '../server/lsp/text.ts';

import { HAS_LINT } from './helpers/lsp.ts';

const VIEW = `export function View(props: { on: boolean; name: string }) {
  if (props.on == true) {
    return null;
  }

  return (
    <div
      className="x"
      onClick={() => props.on == false}
    >
      <img src="/logo.png" />
      {props.on == false ? 'yes' : 'no'}
      Hello
      world {props.on == false}
      {[1].map((n) => (
        <b key={n}>{n == 1}</b>
      ))}
    </div>
  );
}

export const text = \`
\${1 == 2}
\`;
`;

function apply(text: string, edit: TextEdit | undefined): string | undefined {
  if (edit === undefined) {
    return undefined;
  }

  const starts = createLineStarts(text);

  return (
    text.slice(0, offsetAt(starts, text, edit.range.start)) +
    edit.newText +
    text.slice(offsetAt(starts, text, edit.range.end))
  );
}

function lineOf(text: string, code: string): number {
  return text.slice(0, text.indexOf(code)).split('\n').length - 1;
}

function disable(path: string, text: string, code: string, rule = 'eqeqeq'): string | undefined {
  const problem = { line: lineOf(text, code), rule };
  const edits = buildDisableEdits(`file:///${path}`, text, createLineStarts(text), [problem]);

  return apply(text, edits.get(problem));
}

function before(text: string, code: string, comment: string): string {
  const lines = text.split('\n');

  lines.splice(lineOf(text, code), 0, comment);

  return lines.join('\n');
}

test.skipIf(!HAS_LINT)('the comment is written as the code around it asks', () => {
  for (const [code, comment] of [
    ['if (props.on', '  // eslint-disable-next-line eqeqeq'],
    ['onClick=', '      // eslint-disable-next-line eqeqeq'],
    ['<img', '      {/* eslint-disable-next-line eqeqeq */}'],
    ['{props.on == false ?', '      {/* eslint-disable-next-line eqeqeq */}'],
    ['<b key', '        // eslint-disable-next-line eqeqeq'],
  ] as const) {
    expect(disable('a.tsx', VIEW, code)).toEqual(before(VIEW, code, comment));
  }
});

test.skipIf(!HAS_LINT)(
  'no comment is offered where each form of it would change what the code does',
  () => {
    expect(disable('a.tsx', VIEW, 'world {')).toEqual(undefined);
    expect(disable('a.tsx', VIEW, '${1 == 2}')).toEqual(undefined);
    expect(disable('a.ts', 'const a = ;\na == 1;\n', 'a == 1')).toEqual(undefined);
  },
);

test.skipIf(!HAS_LINT)('a rule joins the comment that already disables others for the line', () => {
  for (const [comment, joined] of [
    ['// eslint-disable-next-line no-var', '// eslint-disable-next-line no-var, eqeqeq'],
    ['// oxlint-disable-next-line a, b', '// oxlint-disable-next-line a, b, eqeqeq'],
    ['// eslint-disable-next-line a -- why', '// eslint-disable-next-line a, eqeqeq -- why'],
    ['/* eslint-disable-next-line a */', '/* eslint-disable-next-line a, eqeqeq */'],
    [
      '/* eslint-disable-next-line\n   a -- why */',
      '/* eslint-disable-next-line\n   a, eqeqeq -- why */',
    ],
    ['f(); // eslint-disable-next-line a', 'f(); // eslint-disable-next-line a, eqeqeq'],
  ] as const) {
    expect(disable('a.ts', `${comment}\nvar a = b == c;\n`, 'var a')).toEqual(
      `${joined}\nvar a = b == c;\n`,
    );
  }

  expect(
    disable('a.tsx', '<p>\n  {/* eslint-disable-next-line a */}\n  {b == c}\n</p>;\n', '{b =='),
  ).toEqual('<p>\n  {/* eslint-disable-next-line a, eqeqeq */}\n  {b == c}\n</p>;\n');
});

test.skipIf(!HAS_LINT)('a comment that covers the rule or every rule is left as it is', () => {
  for (const comment of [
    '// eslint-disable-next-line eqeqeq',
    '// eslint-disable-next-line',
    '/* eslint-disable-next-line -- why */',
  ]) {
    expect(disable('a.ts', `${comment}\na == b;\n`, 'a == b')).toEqual(undefined);
  }
});

test.skipIf(!HAS_LINT)('what only looks like such a comment is not one', () => {
  const text = 'const a = `\n// eslint-disable-next-line no-var\n${b == c}`;\n';

  expect(disable('a.ts', text, '${b')).toEqual(undefined);

  expect(disable('a.ts', '// eslint-disable-next-line no-var\n\na == b;\n', 'a == b')).toEqual(
    '// eslint-disable-next-line no-var\n\n// eslint-disable-next-line eqeqeq\na == b;\n',
  );
});

test.skipIf(!HAS_LINT)('each problem of a selection gets the comment that suits its place', () => {
  const codes = ['if (props.on', '<img', 'world {', '<b key', '{props.on == false ?'];
  const problems = codes.map((code) => ({ line: lineOf(VIEW, code), rule: 'eqeqeq' }));
  const edits = buildDisableEdits('file:///a.tsx', VIEW, createLineStarts(VIEW), problems);

  expect(problems.map((problem) => apply(VIEW, edits.get(problem)))).toEqual(
    codes.map((code) => disable('a.tsx', VIEW, code)),
  );
});

test.skipIf(!HAS_LINT)('a cast is read as TypeScript, and a macro never runs', () => {
  const folder = mkdtempSync(join(tmpdir(), 'zed-bun-macro-'));
  const ran = join(folder, 'ran');

  writeFileSync(
    join(folder, 'macro.ts'),
    `import { writeFileSync } from 'node:fs';

export function now(): number {
  writeFileSync(${JSON.stringify(ran)}, '');

  return 1;
}
`,
  );

  const path = JSON.stringify(join(folder, 'macro.ts')).slice(1, -1);

  for (const statement of [
    `import { now } from '${path}' with { type: 'macro' };`,
    `import { now } from "macro:${path}";`,
  ]) {
    const text = `${statement}\n\n<number>now() == 1;\n`;

    expect(disable('a.ts', text, '<number>')).toEqual(
      before(text, '<number>', '// eslint-disable-next-line eqeqeq'),
    );
  }

  const hidden = `import { now } from '${path}' with { type: 'm\\x61cro' };\n\nnow() == 1;\n`;

  expect(disable('a.ts', hidden, 'now() ==')).toEqual(undefined);
  expect(Bun.file(ran).size).toEqual(0);
});

test.skipIf(!HAS_LINT)(
  'bun lint obeys each comment, and finds nothing new',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'zed-bun-directive-'));
    const path = join(cwd, 'a.tsx');

    writeFileSync(join(cwd, 'package.json'), '{}\n');
    writeFileSync(join(cwd, 'bunfig.toml'), '[lint.rules]\neqeqeq = "error"\n"no-var" = "error"\n');

    const lint = async (text: string): Promise<LintMessage[]> => {
      const outcome = await runBun(buildLintArgs(path, false), { cwd, stdin: text }).outcome;
      const report = parseLintOutput(outcome?.stdout ?? '');

      if ('failure' in report) {
        throw new Error(report.failure);
      }

      return report.messages;
    };

    const text = `${VIEW}
// eslint-disable-next-line no-var -- it is old
export var old = 1 == 2;
`;

    const messages = await lint(text);
    const everywhere = { start: { line: 0, character: 0 }, end: { line: 99, character: 0 } };

    const edited = buildLintActions(messages, text, 'file:///a.tsx', everywhere, true)
      .filter((action) => action.title === 'Disable eqeqeq for this line')
      .map((action) => apply(text, action.edit?.changes?.['file:///a.tsx']?.[0]) ?? '');

    const counts = await Promise.all(edited.map(async (after) => (await lint(after)).length));

    expect(messages.length).toBeGreaterThan(edited.length);
    expect(edited).toHaveLength(5);
    expect(counts).toEqual(edited.map(() => messages.length - 1));
  },
  30_000,
);
