import { expect, test } from 'bun:test';

import { readLockfile } from '../server/lsp/audit.ts';
import {
  buildDistTagsUrl,
  buildPackageDiagnostics,
  buildUpdateActions,
  buildUpdatedRange,
  findDeclaredDependencies,
  findNewer,
  isFromRegistry,
  readInstalled,
} from '../server/lsp/packages.ts';
import type { Facts, Installed } from '../server/lsp/packages.ts';
import type { Range } from '../server/lsp/protocol.ts';
import { DEFAULT_REGISTRY } from '../server/lsp/registry.ts';
import type { Registry } from '../server/lsp/registry.ts';

const PACKAGE = `{
  "name": "probe",
  "dependencies": {
    "minimist": "^1.2.0",
    "left-pad": "1.0.0",
    "@acme/runtime": "workspace:*"
  },
  "devDependencies": {
    "request": "2.88.2",
    "@acme/private": "1.0.0",
    "missing": "^3.0.0"
  }
}
`;

const REGISTRY: Registry = { url: DEFAULT_REGISTRY, privateScopes: new Set(['@acme']) };

const FACTS = new Map<string, Facts>([
  ['minimist@1.2.0', { tags: { latest: '1.2.8' }, deprecated: undefined }],
  ['left-pad@2.0.0', { tags: { latest: '2.0.0' }, deprecated: undefined }],
  ['request@2.88.2', { tags: { latest: '2.88.2' }, deprecated: 'request has been deprecated' }],
]);

function readFacts(name: string, version: string): Facts | undefined {
  return FACTS.get(`${name}@${version}`);
}

const INSTALLED = new Map<string, Installed>([
  ['minimist', { version: '1.2.0', allowed: true, asked: true }],
  ['left-pad', { version: '2.0.0', allowed: false, asked: true }],
  ['request', { version: '2.88.2', allowed: true, asked: true }],
  ['missing', { version: undefined, allowed: false, asked: false }],
]);

test('dependencies are found with the places of their names and versions', () => {
  const declared = findDeclaredDependencies(PACKAGE);

  expect(
    declared.map((dependency) => [
      dependency.name,
      PACKAGE.slice(dependency.valueStart, dependency.valueEnd),
    ]),
  ).toEqual([
    ['minimist', '^1.2.0'],
    ['left-pad', '1.0.0'],
    ['@acme/runtime', 'workspace:*'],
    ['request', '2.88.2'],
    ['@acme/private', '1.0.0'],
    ['missing', '^3.0.0'],
  ]);
});

test("a workspace, a path, git and a private scope's packages never go to the public registry", () => {
  const declared = findDeclaredDependencies(PACKAGE);

  expect(
    declared
      .filter((dependency) => isFromRegistry(dependency, REGISTRY))
      .map((dependency) => dependency.name),
  ).toEqual(['minimist', 'left-pad', 'request', 'missing']);

  const shapes = ['file:../x', 'github:a/b', 'git+ssh://x', 'npm:other@1', 'user/repo'];

  expect(
    shapes.map((range) =>
      isFromRegistry(
        { name: 'x', range, peer: false, keyStart: 0, keyEnd: 0, valueStart: 0, valueEnd: 0 },
        REGISTRY,
      ),
    ),
  ).toEqual([false, false, false, false, false]);

  expect(buildDistTagsUrl(DEFAULT_REGISTRY, '@types/bun')).toEqual(
    'https://registry.npmjs.org/-/package/@types%2Fbun/dist-tags',
  );
});

test('what bun.lock took from a workspace or git is never asked of the registry, whatever its range', () => {
  const lockfile = readLockfile(`{
    "workspaces": {
      "": { "name": "app", "dependencies": { "internal-lib": "^1.0.0", "left-pad": "1.0.0", "shared": "^2.0.0" } },
      "packages/internal-lib": { "name": "internal-lib", "version": "1.0.0" },
    },
    "packages": {
      "internal-lib": ["internal-lib@workspace:packages/internal-lib"],
      "left-pad": ["left-pad@1.0.0", "", {}, "sha512-a"],
      "shared": ["shared@github:corp/shared#abc1234", {}, "abc1234"],
    }
  }`);

  const [workspace] = lockfile?.workspaces ?? [];

  if (lockfile === undefined || workspace === undefined) {
    throw new Error('no lockfile');
  }

  const declared = findDeclaredDependencies(
    '{ "dependencies": { "internal-lib": "^1.0.0", "left-pad": "1.0.0", "shared": "^2.0.0" } }',
  );

  expect(readInstalled(lockfile, workspace, declared, REGISTRY)).toEqual(
    new Map([['left-pad', { version: '1.0.0', allowed: true, asked: true }]]),
  );
});

function readFrom(
  lock: string,
  manifest: string,
  registry: Registry = REGISTRY,
): Map<string, Installed> {
  const lockfile = readLockfile(lock);
  const [workspace] = lockfile?.workspaces ?? [];

  if (lockfile === undefined || workspace === undefined) {
    throw new Error('no lockfile');
  }

  return readInstalled(lockfile, workspace, findDeclaredDependencies(manifest), registry);
}

test('a package that came from another registry is checked, and never asked for by name', () => {
  const lock = `{
    "workspaces": { "": { "name": "app" } },
    "packages": {
      "public": ["public@1.0.0", "", {}, "sha512-a"],
      "secret": ["secret@1.0.0", "https://npm.corp.example/secret/-/secret-1.0.0.tgz", {}, "sha512-b"],
      "swapped": ["@corp/fork@1.0.0", "", {}, "sha512-c"],
    }
  }`;

  const manifest =
    '{ "dependencies": { "public": "^1.0.0", "secret": "^2.0.0", "swapped": "^1.0.0" } }';

  const read = (url: string | undefined): (string | boolean)[][] =>
    [...readFrom(lock, manifest, { url, privateScopes: new Set() })].map(
      ([name, { allowed, asked }]) => [name, allowed, asked],
    );

  expect(read(DEFAULT_REGISTRY)).toEqual([
    ['public', true, true],
    ['secret', false, false],
    ['swapped', true, false],
  ]);

  expect(read('https://npm.corp.example/npm')).toEqual([
    ['public', true, true],
    ['secret', false, true],
    ['swapped', true, false],
  ]);

  expect(read(undefined).map(([, , asked]) => asked)).toEqual([false, false, false]);
});

test('an override decides the version, whatever the range', () => {
  const lock = `{
    "workspaces": { "": { "name": "app" } },
    "overrides": {
      "pinned": "3.0.1",
      "ranged@^2": { ".": "3.0.1" },
      "parent": { "other": "3.0.1" },
    },
    "packages": {
      "pinned": ["pinned@3.0.1", "", {}, "sha512-a"],
      "ranged": ["ranged@3.0.1", "", {}, "sha512-b"],
      "parent": ["parent@3.0.1", "", {}, "sha512-c"],
      "other": ["other@3.0.1", "", {}, "sha512-d"],
    }
  }`;

  const manifest =
    '{ "dependencies": { "pinned": "^2.0.0", "ranged": "^2.0.0", "parent": "^2.0.0", "other": "^2.0.0" } }';

  expect([...readFrom(lock, manifest)].map(([name, { allowed }]) => [name, allowed])).toEqual([
    ['pinned', true],
    ['ranged', true],
    ['parent', false],
    ['other', false],
  ]);
});

test('a peer that bun install left out is not missing, one that it has not seen is', () => {
  const lock = `{
    "workspaces": {
      "": {
        "name": "library",
        "devDependencies": { "both": "^1.0.0" },
        "peerDependencies": { "both": "^1.0.0", "optional": "^3.0.0", "older": "^18.0.0" },
        "optionalPeers": ["optional"],
      },
    },
    "packages": { "older": ["older@17.0.2", "", {}, "sha512-a"] }
  }`;

  const manifest = `{
    "devDependencies": { "both": "^1.0.0" },
    "peerDependencies": {
      "both": "^1.0.0",
      "optional": "^3.0.0",
      "older": "^18.0.0",
      "added": "^1.0.0"
    }
  }`;

  expect([...readFrom(lock, manifest)].map(([name, { version }]) => [name, version])).toEqual([
    ['both', undefined],
    ['added', undefined],
  ]);
});

test('an update keeps the shape of a simple range and leaves others alone', () => {
  expect(
    ['^1.2.0', '~1.2.0', '1.2.0', '=1.2.0', '>=1.0.0 <2', '1.x'].map((range) =>
      buildUpdatedRange(range, '1.2.8'),
    ),
  ).toEqual(['^1.2.8', '~1.2.8', '1.2.8', '=1.2.8', undefined, undefined]);

  expect(['18', '^18', '~18.2', 'v18'].map((range) => buildUpdatedRange(range, '19.1.0'))).toEqual([
    '19',
    '^19',
    '~19.1',
    '19',
  ]);

  expect(buildUpdatedRange('18', '19.0.0-rc.1')).toEqual('19.0.0-rc.1');

  expect(
    ['^18', '~18.3', '18', '=18', '18.3'].map((range) => buildUpdatedRange(range, '18.3.1')),
  ).toEqual(['^18.3.1', '~18.3.1', undefined, undefined, undefined]);
});

test('what the install lacks is a warning, a newer version is information', () => {
  const declared = findDeclaredDependencies(PACKAGE);
  const diagnostics = buildPackageDiagnostics(PACKAGE, declared, INSTALLED, readFacts, true);

  expect(
    diagnostics.map((diagnostic) => [
      diagnostic.severity,
      diagnostic.range.start.line,
      diagnostic.message,
    ]),
  ).toEqual([
    [3, 3, '1.2.8 is the latest version; 1.2.0 is installed.'],
    [2, 4, 'bun.lock has 2.0.0, which 1.0.0 does not allow: run bun install.'],
    [2, 8, 'request 2.88.2 is deprecated: request has been deprecated'],
    [2, 10, 'missing is not in bun.lock: run bun install.'],
  ]);

  const quiet = buildPackageDiagnostics(PACKAGE, declared, INSTALLED, readFacts, false);

  expect(quiet.some((diagnostic) => diagnostic.code === 'outdated')).toEqual(false);
});

function cursorAt(line: number): Range {
  return { start: { line, character: 6 }, end: { line, character: 6 } };
}

test('an update is offered on its own line only, and all of them beside it when there are several', () => {
  const declared = findDeclaredDependencies(PACKAGE);

  const latest = new Map([
    ['minimist', '1.2.8'],
    ['request', '3.0.0'],
  ]);

  expect(
    buildUpdateActions('file:///p/package.json', PACKAGE, declared, latest, cursorAt(1)),
  ).toEqual([]);

  const actions = buildUpdateActions(
    'file:///p/package.json',
    PACKAGE,
    declared,
    latest,
    cursorAt(3),
  );

  expect(
    actions.map((action) => [
      action.title,
      action.edit?.changes?.['file:///p/package.json']?.map((edit) => edit.newText),
    ]),
  ).toEqual([
    ['Update minimist to ^1.2.8', ['^1.2.8']],
    ['Update all 2 outdated dependencies in this file', ['^1.2.8', '3.0.0']],
  ]);
});

test('a prerelease is compared with its own channel, and with latest only on a later line', () => {
  const tags = { latest: '1.4.5', canary: '1.4.6-canary.20261201T000000' };

  expect(findNewer('1.4.5-canary.20261127T141111', tags)).toEqual({
    version: '1.4.6-canary.20261201T000000',
    tag: 'canary',
  });

  expect(findNewer('1.4.5-canary.20261127T141111', { latest: '1.4.5' })).toEqual(undefined);

  expect(findNewer('1.4.4-canary.1', { latest: '1.4.5' })).toEqual({
    version: '1.4.5',
    tag: 'latest',
  });

  expect(findNewer('1.0.0-rc.6', { latest: '1.0.0-rc.7' })).toEqual({
    version: '1.0.0-rc.7',
    tag: 'latest',
  });

  expect(findNewer('1.2.0', { latest: '1.2.0' })).toEqual(undefined);
});
