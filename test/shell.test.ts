import { expect, test } from 'bun:test';

import { encodeTokens, findShellTokens } from '../server/lsp/shell.ts';

function read(source: string): [string, string][] {
  return findShellTokens(source).map((token) => [token.type, source.slice(token.start, token.end)]);
}

test('a command, its flags, strings, variables and operators are told apart', () => {
  const source = "await $`FOO=1 ls -la 'my dir' $HOME | grep -c x > out.txt && echo 2`;";

  expect(read(source)).toEqual([
    ['variable', 'FOO'],
    ['function', 'ls'],
    ['parameter', '-la'],
    ['string', "'my dir'"],
    ['variable', '$HOME'],
    ['operator', '|'],
    ['function', 'grep'],
    ['parameter', '-c'],
    ['operator', '>'],
    ['operator', '&&'],
    ['function', 'echo'],
    ['number', '2'],
  ]);
});

test('an interpolation is left to TypeScript, and in command position it is the command', () => {
  const source = 'await $`${tool} --flag ${file} 2>&1`.quiet();';

  expect(read(source)).toEqual([
    ['parameter', '--flag'],
    ['operator', '2>&1'],
  ]);
});

test('only Bun Shell templates count, wherever the code puts them', () => {
  const source = `const re = /\`$/; // not a template: $\`rm -rf\`
const plain = \`ls -la\`;
const other = foo.$\`ls\`;
const tagged = Bun.$\`git \${\`status\`} --short\`;
const inside = $\`echo \${$\`pwd\`.text()}\`;`;

  expect(read(source)).toEqual([
    ['function', 'git'],
    ['parameter', '--short'],
    ['function', 'echo'],
    ['function', 'pwd'],
  ]);
});

test('markup and regular expressions before a command do not hide it', () => {
  const source = `const view = <p>It's at http://localhost</p>;
const text = <Foo a={b} />;
const safe = text.replace(/>/g, "'");
await $\`ls\`;`;

  expect(read(source)).toEqual([['function', 'ls']]);
});

test('a string around an interpolation stays a string on both sides', () => {
  const source = 'await $`echo "a ${b} c" done`;';

  expect(read(source)).toEqual([
    ['function', 'echo'],
    ['string', '"a '],
    ['string', ' c"'],
  ]);
});

test('tokens are encoded relative to the one before, and cut where a line ends', () => {
  const source = "$`ls -la 'a\nb'`";

  expect(encodeTokens(source, findShellTokens(source))).toEqual([
    0, 2, 2, 0, 0, 0, 3, 3, 1, 0, 0, 4, 2, 2, 0, 1, 0, 2, 2, 0,
  ]);
});

test('a new line starts a new command, as in a shell script', () => {
  expect(read('$`cd dist\nls -la`')).toEqual([
    ['function', 'cd'],
    ['function', 'ls'],
    ['parameter', '-la'],
  ]);
});
