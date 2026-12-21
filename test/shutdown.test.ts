import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createProject } from './helpers/fixture.ts';
import {
  BUN_PROJECT,
  connected,
  notify,
  QUIET,
  request,
  start,
  stopServer,
} from './helpers/lsp.ts';

afterEach(() => {
  stopServer();
});

const HANGING_TEST = `import { test } from 'bun:test';

test('hangs', async () => {
  await Bun.sleep(60_000);
}, 120_000);
`;

function isRunning(name: string): boolean {
  return Bun.spawnSync(['pgrep', '-f', name]).exitCode === 0;
}

async function waitForRunning(
  name: string,
  running: boolean,
  deadline = Date.now() + 10_000,
): Promise<boolean> {
  if (isRunning(name) === running || Date.now() >= deadline) {
    return isRunning(name);
  }

  await Bun.sleep(100);

  return waitForRunning(name, running, deadline);
}

async function closeDuringHangingTest(close: () => Promise<void>): Promise<boolean[]> {
  const name = `hang-${process.pid}-${Date.now()}.test.ts`;
  const root = createProject({ ...BUN_PROJECT, [`tests/${name}`]: HANGING_TEST });

  try {
    await start(root, { ...QUIET, lint: { enabled: false } });

    const uri = pathToFileURL(join(root, 'tests', name)).href;

    await request('workspace/executeCommand', { command: 'bun.runCoverage', arguments: [uri] });

    const before = await waitForRunning(name, true);

    await close();
    await connected().exited;

    return [before, await waitForRunning(name, false)];
  } finally {
    Bun.spawnSync(['pkill', '-f', name]);
  }
}

test('shutdown and exit stop the tools the server started', async () => {
  expect(
    await closeDuringHangingTest(async () => {
      await request('shutdown', null);
      notify('exit', null);
    }),
  ).toEqual([true, false]);
}, 30_000);

test('stdin closing stops the tools the server started', async () => {
  expect(
    await closeDuringHangingTest(() => {
      connected().end();

      return Promise.resolve();
    }),
  ).toEqual([true, false]);
}, 30_000);
