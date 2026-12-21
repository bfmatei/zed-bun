import { expect, test } from 'bun:test';

import { DEFAULT_SETTINGS, readSettings } from '../server/lsp/settings.ts';

test('missing settings are the defaults', () => {
  expect(readSettings(undefined)).toEqual(DEFAULT_SETTINGS);
});

test('given settings replace the defaults and wrong values fall back', () => {
  const settings = readSettings({
    lint: { enabled: false, run: 'onSave', debounce: -1 },
    typecheck: { build: true, project: 'tsconfig.app.json' },
    test: { runOnSave: 'yes' },
  });

  expect(settings.lint).toEqual({ ...DEFAULT_SETTINGS.lint, enabled: false, run: 'onSave' });

  expect(settings.typecheck).toEqual({
    ...DEFAULT_SETTINGS.typecheck,
    build: true,
    project: 'tsconfig.app.json',
  });

  expect(settings.test).toEqual(DEFAULT_SETTINGS.test);
});

test('settings nested under the server name are read too', () => {
  expect(readSettings({ bun: { test: { enabled: false } } }).test.enabled).toEqual(false);
});
