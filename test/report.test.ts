import { expect, test } from 'bun:test';

import { formatRunFailure, formatTestReport } from '../server/lsp/report.ts';
import type { TestCase, TestReport } from '../server/lsp/tests.ts';

const SOURCE = `import { describe, expect, test } from 'bun:test';

describe('maths', () => {
  describe('adding', () => {
    test('adds | plus', () => expect(1 + 1).toBe(2));
  });
  test('subtracts', () => {
    expect(2 - 1).toBe(2);
  });
  test.skip('later', () => {});
});
`;

const FAILURE = {
  line: 8,
  column: 5,
  name: 'maths > subtracts',
  message: 'expect(received).toBe(expected)\n\nExpected: 2\nReceived: 1',
};

const SUBTRACTS: TestCase = {
  name: 'subtracts',
  suites: ['maths'],
  status: 'failed',
  seconds: 0.0012,
  line: 7,
  failure: FAILURE,
};

const REPORT: TestReport = {
  passed: 1,
  failed: 1,
  skipped: 1,
  ran: ['maths > adding > adds | plus', 'maths > subtracts'],
  failures: [FAILURE],
  cases: [
    {
      name: 'adds | plus',
      suites: ['maths', 'adding'],
      status: 'passed',
      seconds: 0.000012,
      line: 5,
      failure: undefined,
    },
    SUBTRACTS,
    {
      name: 'later',
      suites: ['maths'],
      status: 'skipped',
      seconds: 0,
      line: 10,
      failure: undefined,
    },
  ],
};

const CONTEXT = {
  label: 'bun test tests/math.test.ts',
  root: '/p',
  testPath: '/p/tests/math.test.ts',
  ranAt: new Date(2026, 11, 2, 11, 42, 5),
  name: undefined,
  source: SOURCE,
};

test('a report lists every test, then each failure as a diff with its code', () => {
  expect(formatTestReport(REPORT, CONTEXT)).toEqual(
    `# bun test tests/math.test.ts

**1 passed, 1 failed, 1 skipped** in 1.21 ms, at 11:42:05.

| Test | Result | Time |
| --- | --- | --- |
| maths > adding > adds \\| plus | passed | 0.01 ms |
| maths > subtracts | **failed** | 1.20 ms |
| maths > later | skipped | 0.00 ms |

## Failures

### maths > subtracts

[tests/math.test.ts:8:5](file:///p/tests/math.test.ts)

\`\`\`diff
expect(received).toBe(expected)

- Expected: 2
+ Received: 1
\`\`\`

<details>
<summary>Code</summary>

\`\`\`ts
test('subtracts', () => {
  expect(2 - 1).toBe(2); // failed here
});
\`\`\`

</details>
`,
  );
});

test('a test whose call is not found has no code, and a long one stops a little past its failure', () => {
  const lost = formatTestReport(REPORT, { ...CONTEXT, source: '' });

  expect(lost.includes('<details>')).toEqual(false);

  const body = Array.from({ length: 60 }, (_, index) => `  const n${index} = ${index};`);
  const long = ["test('long', () => {", ...body, '  expect(1).toBe(2);', '});', ''].join('\n');
  const failure = { line: 62, column: 3, name: 'long', message: 'failed' };

  const report = formatTestReport(
    {
      ...REPORT,
      failures: [failure],
      cases: [{ name: 'long', suites: [], status: 'failed', seconds: 0, line: 1, failure }],
    },
    { ...CONTEXT, source: long },
  );

  expect(report.includes('  expect(1).toBe(2); // failed here')).toEqual(true);
  expect(report.includes('// ...')).toEqual(true);
});

test('a run of one test leaves out the tests it did not run', () => {
  const report = formatTestReport(REPORT, { ...CONTEXT, name: 'maths > subtracts' });

  expect(report.includes('later')).toEqual(false);
  expect(report.split('\n')[2]).toEqual('**1 passed, 1 failed** in 1.21 ms, at 11:42:05.');
});

test("bun's own object diff is kept as it is", () => {
  const message = 'expect(received).toEqual(expected)\n\n@@ -1,3 +1,3 @@\n-   "a": 2,\n+   "a": 1,';

  const report = formatTestReport(
    { ...REPORT, cases: [{ ...SUBTRACTS, failure: { ...FAILURE, message } }] },
    CONTEXT,
  );

  expect(report.includes(`\`\`\`diff\n${message}\n\`\`\``)).toEqual(true);
});

test('a run that could not start shows what bun test printed', () => {
  expect(formatRunFailure(CONTEXT, 'error: Cannot find module\n')).toEqual(
    '# bun test tests/math.test.ts\n\n**Could not run**, at 11:42:05.\n\n```text\nerror: Cannot find module\n```\n',
  );
});
