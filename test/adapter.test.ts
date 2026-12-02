import { expect, test } from 'bun:test';

import { prepareRequest } from '../server/dap/adapter.ts';

function launch(args: Record<string, unknown>): unknown {
  return prepareRequest({ type: 'request', seq: 1, command: 'launch', arguments: args }).arguments;
}

test('a test run under the debugger has no timeout unless it sets one', () => {
  expect(launch({ runtime: 'bun', runtimeArgs: ['test', 'a.test.ts'] })).toEqual({
    runtime: 'bun',
    runtimeArgs: ['test', 'a.test.ts', '--timeout=0'],
    __skipValidation: true,
  });

  expect(launch({ runtime: 'bun', program: 'a.test.ts' })).toEqual({
    runtime: 'bun',
    program: 'a.test.ts',
    runtimeArgs: ['test', '--timeout=0'],
  });

  expect(launch({ runtime: 'bun', runtimeArgs: ['test', '--timeout=100', 'a.test.ts'] })).toEqual({
    runtime: 'bun',
    runtimeArgs: ['test', '--timeout=100', 'a.test.ts'],
    __skipValidation: true,
  });
});

test('a script runs as it is, and the client is taken to send configurationDone', () => {
  expect(launch({ runtime: 'bun', program: 'a.ts' })).toEqual({ runtime: 'bun', program: 'a.ts' });

  const initialize = prepareRequest({
    type: 'request',
    seq: 1,
    command: 'initialize',
    arguments: { clientID: 'zed' },
  });

  expect(initialize.arguments).toEqual({ clientID: 'zed', supportsConfigurationDoneRequest: true });
});
