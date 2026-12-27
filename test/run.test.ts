import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRunner, NOT_STARTED, runBun } from '../server/lsp/run.ts';

test('a limited run keeps the start and the end of what it printed, and reads it all', async () => {
  const script = "process.stdout.write('start' + 'x'.repeat(2_000_000) + 'end')";
  const outcome = await runBun(['-e', script], { cwd: tmpdir(), limit: 1000 }).outcome;

  expect(outcome?.exitCode).toEqual(0);
  expect(outcome?.stdout.startsWith('startx')).toEqual(true);
  expect(outcome?.stdout.endsWith('xend')).toEqual(true);
  expect(outcome?.stdout).toContain('bytes left out]');
  expect((outcome?.stdout.length ?? 0) < 1100).toEqual(true);
});

test('both pipes keep their exact byte allowance across many writes', async () => {
  const script = `const chunk = Buffer.alloc(65536, 120);

process.stdout.write('start');
process.stderr.write('first');

for (let i = 0; i < 64; i++) {
  process.stdout.write(chunk);
  process.stderr.write(chunk);
}

process.stdout.write('last');
process.stderr.write('done');`;

  const outcome = await runBun(['-e', script], { cwd: tmpdir(), limit: 9 }).outcome;

  expect(outcome).toEqual({
    exitCode: 0,
    stdout: 'start\n[4194304 bytes left out]\nlast',
    stderr: 'first\n[4194304 bytes left out]\ndone',
  });
});

test('a UTF-8 character across the middle of output at the limit stays intact', async () => {
  const text = '1234\u00e9567';

  const outcome = await runBun(['-e', `process.stdout.write('${text}')`], {
    cwd: tmpdir(),
    limit: 9,
  }).outcome;

  expect(outcome?.stdout).toEqual(text);
});

test('a run that cannot start fails and says why', async () => {
  const cwd = join(tmpdir(), 'zed-bun-no-such-folder');

  expect(await runBun(['--version'], { cwd }).outcome).toEqual({
    exitCode: NOT_STARTED,
    stdout: '',
    stderr: `error: ${cwd} is no longer there\n`,
  });
});

test('a runner stops what it started and starts nothing once stopped', async () => {
  const runner = createRunner();
  const long = runner.run(['-e', 'await Bun.sleep(60_000)'], { cwd: tmpdir() });

  runner.stopAll();
  expect(await long.outcome).toEqual(undefined);
  expect(await runner.run(['--version'], { cwd: tmpdir() }).outcome).toEqual(undefined);
});
