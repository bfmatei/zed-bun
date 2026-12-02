import { isAbsolute, resolve } from 'node:path';

export interface FileCoverage {
  covered: Set<number>;
  missed: number[];
}

export function buildCoverageArgs(directory: string, testPath?: string): string[] {
  return [
    'test',
    ...(testPath === undefined ? [] : [testPath]),
    '--coverage',
    '--coverage-reporter=lcov',
    `--coverage-dir=${directory}`,
  ];
}

export function parseLcov(text: string, root: string): Map<string, FileCoverage> {
  const files = new Map<string, FileCoverage>();
  let path: string | undefined;
  let current: FileCoverage = { covered: new Set(), missed: [] };

  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) {
      const file = line.slice(3).trim();

      path = isAbsolute(file) ? file : resolve(root, file);
      current = { covered: new Set(), missed: [] };
    } else if (line.startsWith('DA:') && path !== undefined) {
      const [number = Number.NaN, hits = Number.NaN] = line.slice(3).split(',').map(Number);

      if (Number.isNaN(number) || Number.isNaN(hits)) {
        continue;
      }

      if (hits > 0) {
        current.covered.add(number);
      } else {
        current.missed.push(number);
      }
    } else if (line.startsWith('end_of_record') && path !== undefined) {
      if (!path.split(/[\\/]/).includes('node_modules')) {
        files.set(path, current);
      }

      path = undefined;
    }
  }

  return files;
}

export function formatCoverageSummary(files: Map<string, FileCoverage>): string {
  let found = 0;
  let hit = 0;

  for (const file of files.values()) {
    found += file.covered.size + file.missed.length;
    hit += file.covered.size;
  }

  const share = found === 0 ? 100 : (hit / found) * 100;

  return `${share.toFixed(1)}% of lines ran, in ${files.size} ${files.size === 1 ? 'file' : 'files'}`;
}
