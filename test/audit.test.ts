import { expect, test } from 'bun:test';

import {
  buildAuditDiagnostics,
  findDependencyRanges,
  findExposures,
  parseAudit,
  readLockfile,
} from '../server/lsp/audit.ts';
import type { Advisory } from '../server/lsp/audit.ts';

const LOCK = `{
  "lockfileVersion": 2,
  "workspaces": {
    "": {
      "name": "probe",
      "dependencies": { "minimist": "1.2.0", },
      "devDependencies": { "mkdirp": "0.5.1", "safe": "1.0.0", },
    },
  },
  "packages": {
    "minimist": ["minimist@1.2.0", "", {}, "sha512-a"],
    "mkdirp": ["mkdirp@0.5.1", "", { "dependencies": { "minimist": "0.0.8" } }, "sha512-b"],
    "mkdirp/minimist": ["minimist@0.0.8", "", {}, "sha512-c"],
    "safe": ["safe@1.0.0", "", {}, "sha512-d"],
  }
}`;

const PACKAGE = `{
  "name": "probe",
  "dependencies": {
    "minimist": "1.2.0"
  },
  "devDependencies": {
    "mkdirp": "0.5.1",
    "safe": "1.0.0"
  }
}
`;

const REPORT = JSON.stringify({
  minimist: [
    {
      url: 'https://github.com/advisories/GHSA-xvch',
      title: 'Prototype Pollution',
      severity: 'critical',
      vulnerable_versions: '>=1.0.0 <1.2.6',
    },
    {
      url: 'https://github.com/advisories/GHSA-xvch',
      title: 'Prototype Pollution',
      severity: 'critical',
      vulnerable_versions: '>=1.0.0 <1.2.6',
    },
    {
      url: 'https://github.com/advisories/GHSA-vh95',
      title: 'Prototype Pollution',
      severity: 'moderate',
      vulnerable_versions: '<0.2.1 || >=1.0.0 <1.2.3',
    },
  ],
});

test('each advisory is kept once', () => {
  expect(
    parseAudit(REPORT)
      ?.get('minimist')
      ?.map((advisory) => advisory.severity),
  ).toEqual(['critical', 'moderate']);

  expect(parseAudit('error: could not reach the registry')).toEqual(undefined);
});

const ANY_VERSION: Advisory = {
  title: 'Advisory',
  url: 'https://github.com/advisories/GHSA-any',
  severity: 'low',
  vulnerableVersions: undefined,
};

test('a vulnerable package is traced to the dependency that brings it in', () => {
  const lockfile = readLockfile(LOCK);
  const [workspace] = lockfile?.workspaces ?? [];

  if (lockfile === undefined || workspace === undefined) {
    throw new Error('no lockfile');
  }

  const reached = [{ name: 'minimist', advisories: [ANY_VERSION] }];

  expect(findExposures(lockfile, workspace, new Map([['minimist', [ANY_VERSION]]]))).toEqual(
    new Map([
      ['minimist', reached],
      ['mkdirp', reached],
    ]),
  );
});

test('a package installed in two versions counts only where the version is vulnerable', () => {
  const lockfile = readLockfile(LOCK);
  const [workspace] = lockfile?.workspaces ?? [];

  if (lockfile === undefined || workspace === undefined) {
    throw new Error('no lockfile');
  }

  const newer = { ...ANY_VERSION, vulnerableVersions: '>=1.0.0 <1.2.6' };

  expect(findExposures(lockfile, workspace, new Map([['minimist', [newer]]]))).toEqual(
    new Map([['minimist', [{ name: 'minimist', advisories: [newer] }]]]),
  );
});

test('a nested scoped package is found under its parent first', () => {
  const lockfile = readLockfile(`{
    "workspaces": { "": { "dependencies": { "@a/b": "1" } } },
    "packages": {
      "@a/b": ["@a/b@1", "", { "dependencies": { "c": "1" } }],
      "@a/b/c": ["c@1", "", { "dependencies": { "d": "1" } }],
      "c": ["c@2", "", {}],
      "d": ["d@1", "", {}],
    }
  }`);

  const [workspace] = lockfile?.workspaces ?? [];

  if (lockfile === undefined || workspace === undefined) {
    throw new Error('no lockfile');
  }

  expect(findExposures(lockfile, workspace, new Map([['d', [ANY_VERSION]]]))).toEqual(
    new Map([['@a/b', [{ name: 'd', advisories: [ANY_VERSION] }]]]),
  );
});

test('diagnostics sit on the dependency to upgrade, as severe as its worst advisory', () => {
  const lockfile = readLockfile(LOCK);
  const [workspace] = lockfile?.workspaces ?? [];
  const advisories = parseAudit(REPORT);

  if (lockfile === undefined || workspace === undefined || advisories === undefined) {
    throw new Error('no input');
  }

  const exposures = findExposures(lockfile, workspace, advisories);
  const diagnostics = buildAuditDiagnostics(PACKAGE, exposures, 'low');

  expect(
    diagnostics.map((diagnostic) => [
      diagnostic.range,
      diagnostic.severity,
      diagnostic.message.split('\n')[0],
    ]),
  ).toEqual([
    [
      { start: { line: 3, character: 4 }, end: { line: 3, character: 14 } },
      1,
      'minimist: Prototype Pollution (critical); Prototype Pollution (moderate)',
    ],
    [
      { start: { line: 6, character: 4 }, end: { line: 6, character: 12 } },
      2,
      'minimist, through mkdirp: Prototype Pollution (moderate)',
    ],
  ]);

  const critical = buildAuditDiagnostics(PACKAGE, exposures, 'critical');

  expect(critical.map((diagnostic) => diagnostic.message.split('\n')[0])).toEqual([
    'minimist: Prototype Pollution (critical)',
  ]);
});

test('dependency keys are found in each dependency field', () => {
  expect([...findDependencyRanges(PACKAGE).keys()]).toEqual(['minimist', 'mkdirp', 'safe']);
});
