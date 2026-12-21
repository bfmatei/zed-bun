import { expect, test } from 'bun:test';

import { buildCoverageArgs, formatCoverageSummary, parseLcov } from '../server/lsp/coverage.ts';

const LCOV = `TN:
SF:src/math.ts
DA:1,1
DA:2,1
DA:5,0
DA:6,0
DA:7,0
DA:9,0
end_of_record
SF:node_modules/dep/index.js
DA:1,0
end_of_record
`;

test("the project's files are read, the dependencies' left out", () => {
  const files = parseLcov(LCOV, '/p');

  expect([...files.keys()]).toEqual(['/p/src/math.ts']);
  expect(formatCoverageSummary(files)).toEqual('33.3% of lines ran, in 1 file');
});

test('a run writes lcov to the folder it is given, for one test file or all', () => {
  expect(buildCoverageArgs('/p/coverage', '/p/tests/a.test.ts')).toEqual([
    'test',
    '/p/tests/a.test.ts',
    '--coverage',
    '--coverage-reporter=lcov',
    '--coverage-dir=/p/coverage',
  ]);

  expect(buildCoverageArgs('/p/coverage')).toEqual([
    'test',
    '--coverage',
    '--coverage-reporter=lcov',
    '--coverage-dir=/p/coverage',
  ]);
});
