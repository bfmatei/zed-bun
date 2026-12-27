import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';

import { createClient } from './helpers/client.ts';
import type { Client, Message } from './helpers/client.ts';
import { createProject, createServerCommand } from './helpers/fixture.ts';
import { at, textAt } from './helpers/read.ts';

const SCRIPT = `let total = 0;
for (let i = 0; i < 3; i++) {
  total += i;
}
console.log('total', total);
`;

const TEST = `import { expect, test } from 'bun:test';

test('adds', () => {
  const sum = 1 + 1;
  expect(sum).toBe(2);
});
`;

let client: Client | undefined;
let seq = 1;

afterEach(() => {
  client?.close();
  client = undefined;
});

function connected(): Client {
  if (client === undefined) {
    throw new Error('no adapter is running');
  }

  return client;
}

function request(command: string, args: Record<string, unknown> = {}): Promise<Message> {
  const id = seq;

  seq += 1;
  client?.send({ type: 'request', seq: id, command, arguments: args });

  return connected().waitFor(
    (message) => message['type'] === 'response' && message['request_seq'] === id,
  );
}

function event(name: string): Promise<Message> {
  return connected().waitFor((message) => message['type'] === 'event' && message['event'] === name);
}

async function stopAt(
  launch: Record<string, unknown>,
  path: string,
  line: number,
): Promise<unknown> {
  const initialize = await request('initialize', {
    clientID: 'zed',
    clientName: 'Zed',
    adapterID: 'Bun',
    pathFormat: 'path',
    linesStartAt1: true,
    columnsStartAt1: true,
    supportsRunInTerminalRequest: true,
  });

  expect(initialize['success']).toEqual(true);

  const launched = request('launch', launch);

  await event('initialized');

  const breakpoints = await request('setBreakpoints', {
    source: { path },
    breakpoints: [{ line }],
  });

  expect(breakpoints['success']).toEqual(true);
  await request('configurationDone');

  const stopped = await event('stopped');

  expect(at(stopped, 'body', 'reason')).toEqual('breakpoint');
  expect((await launched)['success']).toEqual(true);

  const threadId = at(stopped, 'body', 'threadId');
  const trace = await request('stackTrace', { threadId });
  const frame = at(trace, 'body', 'stackFrames', 0);

  expect(at(frame, 'source', 'path')).toEqual(path);

  return frame;
}

function printsTotal(message: Message): boolean {
  return (
    message['event'] === 'output' &&
    Bun.stripANSI(textAt(message, 'body', 'output')).includes('total 3')
  );
}

test('a breakpoint in a script stops the script there', async () => {
  const root = createProject({ 'script.ts': SCRIPT });

  client = createClient(createServerCommand('dap'), root);

  const path = join(root, 'script.ts');
  const frame = await stopAt({ request: 'launch', program: path, cwd: root }, path, 5);

  expect(at(frame, 'line')).toEqual(5);

  const watched = await request('evaluate', {
    expression: 'total',
    frameId: at(frame, 'id'),
    context: 'watch',
  });

  expect(at(watched, 'body', 'result')).toEqual('3');
  await request('continue', { threadId: 1 });

  const output = await connected().waitFor(printsTotal);

  expect(output['event']).toEqual('output');
  await event('terminated');
  expect(connected().messages.filter(printsTotal)).toHaveLength(1);
}, 30_000);

test('a breakpoint in a test stops bun test there, launched as the gutter task is', async () => {
  const root = createProject({ 'math.test.ts': TEST });

  client = createClient(createServerCommand('dap'), root);

  const path = join(root, 'math.test.ts');
  const launch = { request: 'launch', runtimeArgs: ['test', path], cwd: root };

  expect(at(await stopAt(launch, path, 5), 'line')).toEqual(5);
}, 30_000);

test("a debugged test reads the project's .env.test, as in a terminal", async () => {
  const root = createProject({
    '.env': 'TARGET=development\n',
    '.env.test': 'TARGET=test\n',
    'math.test.ts': TEST,
  });

  client = createClient(createServerCommand('dap'), root);

  const path = join(root, 'math.test.ts');
  const launch = { request: 'launch', runtimeArgs: ['test', path], cwd: root };

  const read = await stopAt(launch, path, 5).then((frame) =>
    request('evaluate', {
      expression: 'process.env.TARGET',
      frameId: at(frame, 'id'),
      context: 'watch',
    }),
  );

  expect(textAt(read, 'body', 'result').replaceAll('"', '')).toEqual('test');
}, 30_000);
