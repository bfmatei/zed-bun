import { WebSocketDebugAdapter } from '../../vendor/bun/bun-debug-adapter-protocol/index.ts';
import { TEST_FILE } from '../lsp/tests.ts';
import { createTrace } from '../trace.ts';
import { createFramer, formatFrame } from '../wire.ts';

interface Request {
  type: 'request';
  seq: number;
  command: string;
  arguments?: unknown;
}

export function runDebugAdapter(): void {
  const adapter = new WebSocketDebugAdapter();
  const trace = createTrace('dap');
  let seq = 1;

  function send(message: object): void {
    const framed = { ...message, seq };

    seq += 1;
    trace('out', framed);
    process.stdout.write(formatFrame(framed));

    if ('command' in message && message.command === 'disconnect') {
      exitSoon();
    }
  }

  adapter.on('Adapter.response', send);
  adapter.on('Adapter.event', send);
  adapter.on('Adapter.reverseRequest', send);

  adapter.on('Adapter.error', (error) => {
    process.stderr.write(`zed-bun: ${error.stack ?? error.message}\n`);
  });

  const feed = createFramer((message) => {
    trace('in', message);

    if (isRequest(message)) {
      adapter.emit('Adapter.request', prepareRequest(message));
    }
  });

  process.stdin.on('data', (chunk: Uint8Array) => {
    feed(chunk);
  });

  process.stdin.on('end', () => {
    adapter.close();
    exitSoon();
  });
}

export function prepareRequest(request: Request): Request {
  if (request.command === 'initialize') {
    const args = isObject(request.arguments) ? request.arguments : {};

    return { ...request, arguments: { ...args, supportsConfigurationDoneRequest: true } };
  }

  if (request.command !== 'launch' || !isObject(request.arguments)) {
    return request;
  }

  const args: Record<string, unknown> = { ...request.arguments };

  args['runtime'] ??= process.execPath;

  const runtimeArgs = Array.isArray(args['runtimeArgs']) ? args['runtimeArgs'].map(String) : [];

  if (args['program'] === undefined && runtimeArgs.length > 0) {
    args['__skipValidation'] = true;
  }

  const program = typeof args['program'] === 'string' ? args['program'] : '';
  const isTest = runtimeArgs[0] === 'test' || TEST_FILE.test(program);
  const given = [...runtimeArgs, ...(Array.isArray(args['args']) ? args['args'].map(String) : [])];

  if (isTest && !given.some((arg) => arg.startsWith('--timeout'))) {
    args['runtimeArgs'] =
      runtimeArgs[0] === 'test'
        ? [...runtimeArgs, '--timeout=0']
        : ['test', ...runtimeArgs, '--timeout=0'];
  }

  return { ...request, arguments: args };
}

function isRequest(message: unknown): message is Request {
  return (
    isObject(message) && message['type'] === 'request' && typeof message['command'] === 'string'
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exitSoon(): void {
  setTimeout(() => process.exit(0), 100);
}
