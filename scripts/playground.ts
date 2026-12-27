import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { devDependencies } from '../package.json';

const [FOLDER, OPTION] = process.argv.slice(2);

if (FOLDER === undefined || (OPTION !== undefined && OPTION !== '--release')) {
  process.stderr.write('usage: bun scripts/playground.ts <folder> [--release]\n');
  process.exit(2);
}

const ROOT = resolve(FOLDER);
const BUNDLE = resolve(import.meta.dir, '../dist/zed-bun.js');
const LOCAL = OPTION === undefined;

const FILES: Record<string, string> = {
  '.gitignore': `node_modules/
.trace/
`,
  'package.json': JSON.stringify(
    {
      name: 'zed-bun-playground',
      private: true,
      type: 'module',
      dependencies: { minimist: '1.2.0' },
      devDependencies: { '@types/bun': devDependencies['@types/bun'] },
    },
    null,
    2,
  ),
  'bunfig.toml': `[fmt]
singleQuote = true

[lint]

[lint.rules]
eqeqeq = "error"
"prefer-const" = "error"
"callback-return" = "warn"
`,
  'tsconfig.json': JSON.stringify(
    {
      compilerOptions: {
        strict: true,
        target: 'ESNext',
        module: 'Preserve',
        moduleResolution: 'bundler',
        allowImportingTsExtensions: true,
        noEmit: true,
        types: ['bun'],
      },
      include: ['src', 'tests'],
    },
    null,
    2,
  ),
  'src/lint.ts': `let count = 1;
export const same = count == Number("1");
export const spaced = {a:1,   b:2};
`,
  'src/types.ts': "export const total: number = 'one';\n",
  'src/math.ts': `export function add(a: number, b: number): number {
  return a + b;
}

export function sub(a: number, b: number): number {
  if (a < 0) {
    return 0;
  }

  return a - b;
}
`,
  'src/shell.ts': `import { $ } from 'bun';

const folder = 'src';
await $\`FOO=1 ls -la \${folder} | grep -c ts > /dev/null && echo "done" $HOME\`;
await $\`git status --short 2>&1\`.nothrow();
`,
  'src/entry.ts': `const name = 'x' + String(Math.random());
await import(name);
export {};
`,
  'src/script.ts': `let total = 0;

for (let i = 0; i < 3; i++) {
  total += i;
}

console.log('total', total);
`,
  'tests/math.test.ts': `import { expect, test } from 'bun:test';

import { add, sub } from '../src/math.ts';

test('adds', () => {
  expect(add(1, 2)).toBe(3);
});

test('subtracts', () => {
  expect(sub(3, 1)).toBe(1);
});
`,
  '.zed/settings.json': JSON.stringify(
    {
      format_on_save: 'on',
      formatter: { language_server: { name: 'bun' } },
      languages: Object.fromEntries(
        ['TypeScript', 'TSX', 'JavaScript'].map((language) => [
          language,
          { semantic_tokens: 'combined', debuggers: ['Bun'] },
        ]),
      ),
      lsp: {
        bun: {
          binary: {
            ...(LOCAL && {
              path: process.execPath,
              arguments: ['--no-env-file', '--config=/dev/null', BUNDLE, 'lsp'],
            }),
            env: { ZED_BUN_TRACE: join(ROOT, '.trace') },
          },
          settings: { typecheck: { aot: ['src/entry.ts'] } },
        },
      },
      ...(LOCAL && { dap: { Bun: { binary: BUNDLE } } }),
    },
    null,
    2,
  ),
  '.zed/debug.json': JSON.stringify(
    [
      {
        label: 'Bun: src/script.ts',
        adapter: 'Bun',
        request: 'launch',
        program: '$ZED_WORKTREE_ROOT/src/script.ts',
      },
    ],
    null,
    2,
  ),
  'CHECKLIST.md': `# Trying zed-bun

Each step says what to do and what should happen. Note any step that does not, and paste a screenshot of steps 3, 6 and 7.

1. Open the Project Diagnostics panel (Cmd+Shift+M). Without opening anything, it lists a type error in src/types.ts, two lint problems in src/lint.ts, an --aot warning in src/entry.ts and the minimist advisory in package.json.
2. Open src/lint.ts. The code action button shows on line 1 and line 2, where the problems are, and nowhere else. On \`let\`, press Cmd+. : the fix, the disable comment and the fix-all. Pick **Fix all auto-fixable bun lint problems**, then save (Cmd+S): the object on line 3 is formatted.
3. Open src/shell.ts: the commands, flags, strings, $HOME and the operators inside the two templates have their own colours. Screenshot.
4. Open bunfig.toml, start a new line under [lint.rules] and type \`@typ\`: only names that start with @typ complete, and picking one writes it quoted. Hover \`eqeqeq\` for its documentation; \`callback-return\` is struck through as deprecated.
5. Open package.json: minimist has the audit advisory and a note that 1.2.8 is newer. With the cursor on that line, Cmd+. offers **Update minimist to 1.2.8**.
6. Open tests/math.test.ts, put the cursor inside the \`subtracts\` test, press Cmd+. and pick **Run this test: subtracts**: the \`expect\` line is marked as failing. Pick **Open the test report** from the same menu: a tab shows the run, and **markdown: open preview** renders it. Then pick **Run the tests in this file with coverage**: a notification gives the share of lines that ran and names coverage/lcov.info. With the Coverage LSP extension installed, src/math.ts colours the body of \`sub\` as not run. Screenshot.
7. Back in tests/math.test.ts, set a breakpoint on the \`expect\` of \`adds\` (click left of the line number), then use the run button in the gutter beside \`adds\` and choose to debug it: it stops on the breakpoint. Wait more than five seconds, carry on (F5), and \`adds\` still passes. Screenshot.
8. Run **debugger: start** (F4) and choose **Bun: src/script.ts** with a breakpoint on line 4: it stops there, and \`total 3\` shows in the debug console once it carries on.
`,
};

function run(command: string[]): void {
  const { exitCode } = Bun.spawnSync(command, {
    cwd: ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

for (const [path, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  writeFileSync(join(ROOT, path), text.endsWith('\n') ? text : `${text}\n`);
}

run(['git', 'init', '--quiet']);
run([process.execPath, 'install']);
process.stdout.write(`${ROOT}\n`);
