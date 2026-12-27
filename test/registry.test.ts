import { expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  DEFAULT_REGISTRY,
  isServedBy,
  readRegistry,
  readRegistrySources,
} from '../server/lsp/registry.ts';
import type { Environment } from '../server/lsp/registry.ts';

import { createProject } from './helpers/fixture.ts';

function readUrl(npmrcs: string[], bunfigs: unknown[] = [], env: Environment = {}): unknown {
  return readRegistry({ npmrcs, bunfigs, env }).url;
}

function bunfigWith(registry: unknown): unknown {
  return { install: { registry } };
}

test('the registry is the last that Bun reads: .npmrc, bunfig.toml, then the environment', () => {
  const env = { BUN_CONFIG_REGISTRY: '', NPM_CONFIG_REGISTRY: 'https://e.example' };

  expect(readUrl([])).toEqual(DEFAULT_REGISTRY);
  expect(readUrl(['registry=https://a.example/'])).toEqual('https://a.example');

  expect(readUrl(['registry=https://a.example', 'registry=https://b.example'])).toEqual(
    'https://b.example',
  );

  expect(readUrl(['registry=https://a.example', 'registry='])).toEqual(DEFAULT_REGISTRY);

  expect(readUrl(['registry=https://a.example'], [bunfigWith('https://c.example')])).toEqual(
    'https://c.example',
  );

  expect(readUrl([], [bunfigWith({ url: 'https://c.example/npm/' }), {}])).toEqual(
    'https://c.example/npm',
  );

  expect(readUrl([], [bunfigWith('https://c.example')], env)).toEqual('https://e.example');

  expect(readUrl([], [], { ...env, BUN_CONFIG_REGISTRY: 'https://f.example' })).toEqual(
    'https://f.example',
  );
});

test('a value is read as Bun reads it: quotes, comments, sections and variables', () => {
  const env = { HOST: 'https://a.example' };

  for (const text of [
    'registry = "https://a.example/"',
    "registry='https://a.example'",
    '; registry=https://z.example\r\n  registry = https://a.example/ ; ours\r\n',
    'registry=https://a.example\n[other]\nregistry=https://z.example',
    'registry=${HOST}/${GONE?}',
  ]) {
    expect(readUrl([text], [], env)).toEqual('https://a.example');
  }

  expect(readUrl([], [bunfigWith('$HOST')], env)).toEqual('https://a.example');
});

test('a registry that cannot be read is no registry, not the public one', () => {
  expect(readUrl(['registry=${GONE}'])).toEqual(undefined);
  expect(readUrl([], [bunfigWith('$GONE')])).toEqual(undefined);
  expect(readUrl(['registry=file:///srv/npm'])).toEqual(undefined);
});

test('credentials in the address are left out of it', () => {
  expect(readUrl(['registry=https://user:pass@a.example/npm/'])).toEqual('https://a.example/npm');

  expect(readUrl(['registry=https://a.example/npm/:username=user:_password=pass'])).toEqual(
    'https://a.example/npm',
  );
});

test('a scope with a registry of its own is private, wherever it is set', () => {
  const { privateScopes } = readRegistry({
    npmrcs: [
      '@user:registry=https://a.example',
      '@project:registry=https://b.example\n@none:registry=',
    ],
    bunfigs: [
      { install: { scopes: { global: 'https://c.example' } } },
      { install: { scopes: { '@local': { url: 'https://d.example', token: 't' }, empty: '' } } },
    ],
    env: {},
  });

  expect([...privateScopes]).toEqual(['@user', '@project', '@global', '@local']);
});

test("the user's own files are found where Bun finds them", () => {
  const home = createProject({
    '.npmrc': 'home',
    '.bunfig.toml': 'at = "home"',
    'config/.npmrc': 'config',
    'config/.bunfig.toml': 'at = "config"',
    'elsewhere/npmrc': 'named',
    'empty/none': '',
  });

  const root = createProject({ '.npmrc': 'project', 'bunfig.toml': 'at = "project"' });

  const read = (env: Environment): unknown[] => {
    const { npmrcs, bunfigs } = readRegistrySources(root, env, home);

    return [...npmrcs, ...bunfigs];
  };

  const project = { at: 'project' };

  expect(read({})).toEqual(['home', 'project', { at: 'home' }, project]);

  expect(read({ XDG_CONFIG_HOME: join(home, 'config') })).toEqual([
    'config',
    'project',
    { at: 'config' },
    project,
  ]);

  expect(read({ XDG_CONFIG_HOME: join(home, 'empty') })).toEqual(['home', 'project', {}, project]);

  expect(read({ NPM_CONFIG_USERCONFIG: '~/elsewhere/npmrc' })[0]).toEqual('named');
  expect(read({ npm_config_userconfig: join(home, 'elsewhere/npmrc') })[0]).toEqual('named');
  expect(read({ NPM_CONFIG_USERCONFIG: '~/gone' })[0]).toEqual('');
});

test('a tarball is served by the registry at its origin, npm itself being the empty address', () => {
  const registry = { url: 'https://a.example/npm', privateScopes: new Set<string>() };

  expect(
    ['', 'https://a.example/other/x.tgz', 'https://b.example/x.tgz', './x.tgz', undefined].map(
      (tarball) => isServedBy(registry, tarball),
    ),
  ).toEqual([true, true, false, false, false]);
});
