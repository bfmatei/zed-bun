import { expect, test } from 'bun:test';

import {
  buildBunfigDiagnostics,
  buildCompletions,
  findCompletionContext,
  findRuleKeys,
  parseRules,
} from '../server/lsp/bunfig.ts';
import type { CompletionItem } from '../server/lsp/protocol.ts';

const BUNFIG = `[lint]
typeAware = true
ignorePatterns = ["a[b]/**"] # [lint.rules] in a comment

[lint.rules]
eqeqeq = "error"
"@typescript-eslint/array-type" = [
  "error",
  { default = "array" },
]
'callback-return' = "warn"

[[lint.overrides]]
files = ["test/**"]
rules = { "no-console" = "off", curly = ["error", { all = 1 }] }

[[lint.overrides]]
files = ["*.js"]

[lint.overrides.rules]
prefer-const = "off"

[fmt]
printWidth = 100
`;

const RULES = parseRules(
  JSON.stringify([
    {
      id: 'eqeqeq',
      aliases: ['eslint/eqeqeq'],
      description: 'Require ===',
      fix: 'fixable_fix',
      deprecated: false,
    },
    { id: '@typescript-eslint/array-type', aliases: [], description: 'Array types', fix: 'none' },
    { id: 'callback-return', aliases: [], description: 'Return after callbacks', deprecated: true },
  ]),
);

function offsetAfter(marker: string): number {
  return BUNFIG.indexOf(marker) + marker.length;
}

test('rule keys are found in rules tables and inline rules, and nowhere else', () => {
  const keys = findRuleKeys(BUNFIG).map((key) => [key.name, BUNFIG.slice(key.start, key.end)]);

  expect(keys).toEqual([
    ['eqeqeq', 'eqeqeq'],
    ['@typescript-eslint/array-type', '"@typescript-eslint/array-type"'],
    ['callback-return', "'callback-return'"],
    ['no-console', '"no-console"'],
    ['curly', 'curly'],
    ['prefer-const', 'prefer-const'],
  ]);
});

function completeAt(text: string, offset: number): CompletionItem[] {
  const context = findCompletionContext(text, offset);

  return context === undefined ? [] : buildCompletions(context, RULES, text, offset);
}

function completeTyped(typed: string): string[] {
  const text = BUNFIG.replace('eqeqeq = "error"', `eqeqeq = "error"\n${typed}`);
  const marker = `eqeqeq = "error"\n${typed}`;

  return completeAt(text, text.indexOf(marker) + marker.length).map((item) => item.label);
}

test('a rule name is completed where a key starts, quoted when it has to be', () => {
  const text = BUNFIG.replace('eqeqeq = "error"', 'eqeqeq = "error"\n"@typ"');
  const offset = text.indexOf('"@typ"') + 4;
  const context = findCompletionContext(text, offset);

  expect(context).toEqual({ kind: 'rule', start: offset - 4, end: offset + 2, quoted: true });

  const items = completeAt(text, offset);

  expect(items.map((item) => [item.label, item.textEdit.newText, item.filterText])).toEqual([
    [
      '@typescript-eslint/array-type',
      '"@typescript-eslint/array-type"',
      '"@typescript-eslint/array-type',
    ],
  ]);
});

test('what was typed narrows the names, @ and / included, and an alias matches as itself', () => {
  expect(completeTyped('@typ')).toEqual(['@typescript-eslint/array-type']);
  expect(completeTyped('typ')).toEqual([]);
  expect(completeTyped('eslint/eq')).toEqual(['eslint/eqeqeq']);
  expect(completeTyped('call')).toEqual(['callback-return']);
});

test('a deprecated rule is offered struck through', () => {
  const text = BUNFIG.replace('eqeqeq = "error"', 'eqeqeq = "error"\ncall');
  const [item] = completeAt(text, text.indexOf('\ncall') + 5);

  expect(item?.tags).toEqual([1]);
});

test('a severity is completed after the equals sign, in a table or inline', () => {
  const inTable = findCompletionContext(BUNFIG, offsetAfter('eqeqeq = "e'));

  expect(inTable).toEqual({
    kind: 'severity',
    start: offsetAfter('eqeqeq = '),
    end: offsetAfter('eqeqeq = "error"'),
    quoted: true,
  });

  const inline = findCompletionContext(BUNFIG, offsetAfter('{ "no-console" = "o'));

  expect(inline?.kind).toEqual('severity');

  const afterComma = findCompletionContext(BUNFIG, offsetAfter('"off", cur'));

  expect(afterComma?.kind).toEqual('rule');
});

test('nothing is completed inside a value, a comment or another table', () => {
  expect(findCompletionContext(BUNFIG, offsetAfter('  "err'))).toEqual(undefined);
  expect(findCompletionContext(BUNFIG, offsetAfter('# [lint.r'))).toEqual(undefined);
  expect(findCompletionContext(BUNFIG, offsetAfter('printWi'))).toEqual(undefined);
  expect(findCompletionContext(BUNFIG, offsetAfter('typeAw'))).toEqual(undefined);
});

test('a file that starts with a blank line is read back to its first line, before any table', () => {
  expect(findCompletionContext('\nlint', 5)).toEqual(undefined);
  expect(findCompletionContext('\n\n[lint.rules]\neq', 17)?.kind).toEqual('rule');
  expect(findCompletionContext('\n[lint]', 0)).toEqual(undefined);
});

test('a deprecated rule is marked where it is set', () => {
  const diagnostics = buildBunfigDiagnostics(BUNFIG, RULES);

  expect(diagnostics.map((diagnostic) => [diagnostic.message, diagnostic.range.start])).toEqual([
    ['callback-return is deprecated.', { line: 10, character: 0 }],
  ]);
});

test('rules are found under their aliases too', () => {
  expect(RULES.get('eslint/eqeqeq')?.id).toEqual('eqeqeq');
});
