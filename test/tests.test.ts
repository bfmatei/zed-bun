import { expect, test } from 'bun:test';

import { buildTestArgs, findTestScope, parseJunit, TEST_FILE } from '../server/lsp/tests.ts';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" failures="1">
  <testsuite name="a.test.ts" file="a.test.ts">
    <testcase name="adds" classname="" time="0.1" file="a.test.ts" line="2" assertions="1">
      <failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: 3&#10;Received: 2&#10;">AssertionError: expect(received).toBe(expected)&#10;      at helper (/elsewhere/h.ts:9:1)&#10;      at a.test.ts:3:17&#10;</failure>
    </testcase>
    <testcase name="subtracts &amp; more" classname="" file="a.test.ts" line="6" />
    <testcase name="later" classname="" file="a.test.ts" line="9"><skipped /></testcase>
  </testsuite>
</testsuites>`;

test('a failure sits on the first frame in the test file, with its message', () => {
  const { cases, ...report } = parseJunit(XML, '/p', '/p/a.test.ts');

  expect(cases.map((test) => [test.name, test.status, test.seconds])).toEqual([
    ['adds', 'failed', 0.1],
    ['subtracts & more', 'passed', 0],
    ['later', 'skipped', 0],
  ]);

  expect(report).toEqual({
    passed: 1,
    failed: 1,
    skipped: 1,
    failures: [
      {
        line: 3,
        column: 17,
        name: 'adds',
        message: 'expect(received).toBe(expected)\n\nExpected: 3\nReceived: 2',
      },
    ],
    ran: ['adds', 'subtracts & more'],
  });
});

test('without a frame in the file, a failure sits on the test', () => {
  const report = parseJunit(XML.replace('at a.test.ts:3:17', ''), '/p', '/p/a.test.ts');

  expect(report.failures.map((failure) => [failure.line, failure.column])).toEqual([[2, 1]]);
});

test("bun test's default file names are test files", () => {
  const names = ['a.test.ts', 'a_test.tsx', 'a.spec.mjs', 'a_spec.js', 'test.ts', 'a.tests.ts'];

  expect(names.map((name) => TEST_FILE.test(name))).toEqual([true, true, true, true, false, false]);
});

const SOURCE = `import { describe, expect, test } from 'bun:test';

describe('maths', () => {
  test('adds (with "quotes")', () => {
    const text = ')'; // a ) in a comment
    expect(1 + 1).toBe(2);
  });

  it.skip('waits', async () => {
    await Bun.sleep(1);
  });
});
`;

test('the scope at the cursor is the describe blocks around it and the innermost test', () => {
  expect(findTestScope(SOURCE, SOURCE.indexOf('expect(1'))).toEqual({
    suites: ['maths'],
    inSuite: true,
    test: 'adds (with "quotes")',
  });

  expect(findTestScope(SOURCE, SOURCE.indexOf('Bun.sleep'))).toEqual({
    suites: ['maths'],
    inSuite: true,
    test: 'waits',
  });

  expect(findTestScope(SOURCE, SOURCE.indexOf("describe('maths'") + 20)).toEqual({
    suites: ['maths'],
    inSuite: true,
    test: undefined,
  });

  expect(findTestScope(SOURCE, SOURCE.indexOf('import'))).toEqual({
    suites: [],
    inSuite: false,
    test: undefined,
  });

  const formatted = "describe.each([1])('n %d', () => {\n  test('t', () => {});\n});\n";

  expect(findTestScope(formatted, formatted.indexOf("test('t'") + 5).suites).toEqual(undefined);

  const conditional = "test.if(true)('only here', () => {\n  expect(1).toBe(1);\n});\n";

  expect(findTestScope(conditional, conditional.indexOf('expect')).test).toEqual('only here');
});

test("a run is for a test's whole name, or for every test whose name starts with a block's", () => {
  expect(
    buildTestArgs('/p/a.test.ts', '/tmp/r.xml', { names: ['maths', 'adds (1+1)'], block: false }),
  ).toEqual([
    'test',
    '/p/a.test.ts',
    '--test-name-pattern',
    String.raw`^maths adds \(1\+1\)$`,
    '--reporter=junit',
    '--reporter-outfile=/tmp/r.xml',
  ]);

  expect(
    buildTestArgs('/p/a.test.ts', '/tmp/r.xml', { names: ['maths', 'adding'], block: true })[3],
  ).toEqual('^maths adding ');
});
