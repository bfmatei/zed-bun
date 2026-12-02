import { expect, test } from 'bun:test';

import { buildFormatArgs, buildFormatEdits } from '../server/lsp/format.ts';

test('a range is passed in offsets, and the project script is never run', () => {
  expect(buildFormatArgs('/p/a.ts', { start: 3, end: 9 })).toEqual([
    'fmt',
    '--no-script',
    '--stdin-filepath',
    '/p/a.ts',
    '--range-start=3',
    '--range-end=9',
  ]);
});

test('formatted text replaces the document, and unchanged text needs no edit', () => {
  expect(buildFormatEdits('a\n', 'a\n')).toEqual([]);

  expect(buildFormatEdits('a =1\nb', 'a = 1;\nb;\n')).toEqual([
    {
      range: { start: { line: 0, character: 0 }, end: { line: 1, character: 1 } },
      newText: 'a = 1;\nb;\n',
    },
  ]);
});
