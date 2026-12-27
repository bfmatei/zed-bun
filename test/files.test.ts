import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openPrivateFolder } from '../server/lsp/files.ts';
import { findTestFolder } from '../server/lsp/project.ts';

import { createProject } from './helpers/fixture.ts';

test.skipIf(process.platform === 'win32')(
  'a folder in the shared temporary one is used only when nobody else can reach it',
  () => {
    const name = `zed-bun-private-${process.pid}`;
    const folder = openPrivateFolder(name);

    try {
      expect(folder.startsWith(join(tmpdir(), name))).toEqual(true);
      expect(statSync(folder).mode % 0o1000).toEqual(0o700);
      expect(openPrivateFolder(name)).toEqual(folder);

      chmodSync(folder, 0o755);
      expect(() => openPrivateFolder(name)).toThrow('not a folder of your own');
      rmSync(folder, { recursive: true });

      mkdirSync(`${folder}-other`, { mode: 0o700 });
      symlinkSync(`${folder}-other`, folder);
      expect(() => openPrivateFolder(name)).toThrow('not a folder of your own');
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(`${folder}-other`, { recursive: true, force: true });
    }
  },
);

test('tests run from the nearest folder with test settings, the root when there is none', () => {
  const root = createProject({
    'bunfig.toml': '[test]\n',
    'packages/own/bunfig.toml': 'test.timeout = 10\n',
    'packages/own/deep/bunfig.toml': '[install]\n',
    'packages/broken/bunfig.toml': '[test]\npreload = \n',
    'packages/plain/a.test.ts': '',
  });

  const read = (path: string): string => findTestFolder(root, join(root, path));

  expect(read('packages/own/deep/a.test.ts')).toEqual(join(root, 'packages/own'));
  expect(read('packages/broken/a.test.ts')).toEqual(join(root, 'packages/broken'));
  expect(read('packages/plain/a.test.ts')).toEqual(root);
  expect(read('a.test.ts')).toEqual(root);
  expect(findTestFolder(root, '/elsewhere/a.test.ts')).toEqual(root);
});
