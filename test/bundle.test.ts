import { expect, test } from 'bun:test';
import { join } from 'node:path';

const DIST = join(import.meta.dir, '..', 'dist', 'zed-bun.js');

test('the bundle carries the licences of the code in it', async () => {
  const text = await Bun.file(DIST).text();
  const notices = text.slice(text.lastIndexOf('/*'));

  expect(text.startsWith('// @bun\n')).toEqual(true);

  for (const notice of [
    'zed-bun is under this licence:\n\nMIT License',
    'Permission is hereby granted, free of charge',
    'from https://github.com/oven-sh/bun at bun-v',
    'source-map-js is under this licence:',
    'Copyright (c) 2009-2011, Mozilla Foundation and contributors',
  ]) {
    expect(notices).toContain(notice);
  }
});
