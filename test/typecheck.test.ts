import { expect, test } from 'bun:test';

import { DEFAULT_SETTINGS } from '../server/lsp/settings.ts';
import {
  buildCheckArgs,
  isAotProblem,
  isInDependencies,
  parseCheckOutput,
} from '../server/lsp/typecheck.ts';

const PROJECT = {
  root: '/p',
  bun: true,
  lockfile: true,
  lintConfig: true,
  fmtConfig: true,
  tsconfig: true,
  references: false,
};

test('problems keep their continuation lines and the summary is skipped', () => {
  const output = `src/a.ts(2,28): error TS2322: Type 'number' is not assignable to type 'string'.
  The expected type comes from property 'b'.
src/b.ts(1,1): error TS1005: Expected a semicolon.
Found 2 errors in 2 files, checked 9 files [42.51ms]

   1  src/a.ts:2
   1  src/b.ts:1`;

  expect(parseCheckOutput(output)).toEqual([
    {
      path: 'src/a.ts',
      line: 2,
      column: 28,
      category: 'error',
      code: 'TS2322',
      message:
        "Type 'number' is not assignable to type 'string'.\nThe expected type comes from property 'b'.",
    },
    {
      path: 'src/b.ts',
      line: 1,
      column: 1,
      category: 'error',
      code: 'TS1005',
      message: 'Expected a semicolon.',
    },
  ]);
});

test('a clean run has no problems', () => {
  expect(parseCheckOutput('No type errors in 474 files [67.02ms]\n')).toEqual([]);
});

test('build mode follows the references unless turned off, and a project is passed on', () => {
  expect(buildCheckArgs(DEFAULT_SETTINGS, { ...PROJECT, references: true })).toEqual([
    'check',
    '--no-script',
    '--no-pretty',
    '--all',
    '--build',
  ]);

  const settings = {
    ...DEFAULT_SETTINGS,
    typecheck: { ...DEFAULT_SETTINGS.typecheck, build: false, project: 'tsconfig.app.json' },
  };

  expect(buildCheckArgs(settings, { ...PROJECT, references: true })).toEqual([
    'check',
    '--no-script',
    '--no-pretty',
    '--all',
    '--project',
    'tsconfig.app.json',
  ]);
});

test("an --aot run keeps its own problems in the project's files", () => {
  const output = `src/jobs/schedule.ts(109,24): warning TS100058: the pattern of this regular expression isn't a constant, so it may be compiled when the program runs
node_modules/.bun/fflate@0.8.3/node_modules/fflate/esm/index.mjs(2,15): warning TS100096: The build can't follow the require() that is made here
src/a.ts(1,1): error TS2322: Type 'number' is not assignable to type 'string'.`;

  const kept = parseCheckOutput(output).filter(
    (problem) => isAotProblem(problem) && !isInDependencies(problem),
  );

  expect(kept.map((problem) => problem.path)).toEqual(['src/jobs/schedule.ts']);
});
