import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { createConnection } from '../../server/lsp/rpc.ts';
import { createLanguageServer } from '../../server/lsp/server.ts';
import { formatFrame } from '../../server/wire.ts';

import { createClient, createInbox } from './client.ts';
import type { Client, Message } from './client.ts';
import { createServerCommand } from './fixture.ts';
import type { Environment } from './fixture.ts';
import { isRecord, listAt } from './read.ts';

export const BUN_PROJECT = {
  'package.json': JSON.stringify({
    name: 'fixture',
    private: true,
    type: 'module',
    scripts: { lint: 'echo lint > ran', fmt: 'echo fmt > ran', check: 'echo check > ran' },
  }),
  'bunfig.toml': '[lint]\n\n[lint.rules]\neqeqeq = "error"\n"prefer-const" = "error"\n',
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ESNext',
      module: 'Preserve',
      noEmit: true,
      types: [],
    },
    include: ['src'],
  }),
  'src/lint.ts': "let count = 1;\nexport const same = count == Number('1');\n",
  'src/types.ts': "export const total: number = 'one';\n",
  'tests/math.test.ts': `import { expect, test } from 'bun:test';

test('adds', () => {
  expect(1 + 1).toBe(2);
});

test('subtracts', () => {
  expect(2 - 1).toBe(3);
});
`,
};

export const HAS_LINT = Bun.semver.order(Bun.version, '1.5.0') >= 0;
export const HAS_AOT = Bun.semver.order(Bun.version, '1.5.0') >= 0;
export const HAS_FMT = Bun.semver.order(Bun.version, '1.4.4') >= 0;
export const HAS_CHECK = Bun.semver.order(Bun.version, '1.4.3') >= 0;
export const HAS_FRAMES = Bun.semver.order(Bun.version, '1.4.0') >= 0;

interface Action {
  title: string;
}

let client: Client | undefined;
let id = 1;

export function stopServer(): void {
  client?.close();
  client = undefined;
}

export function connected(): Client {
  if (client === undefined) {
    throw new Error('no server is running');
  }

  return client;
}

export const QUIET = {
  typecheck: { enabled: false },
  audit: { enabled: false },
  packages: { enabled: false },
};

function initialize(
  root: string,
  initializationOptions: unknown,
  capabilities: Record<string, unknown>,
): Promise<Message> {
  const initialized = request('initialize', {
    processId: process.pid,
    rootUri: pathToFileURL(root).href,
    capabilities: {
      window: { workDoneProgress: true, showDocument: { support: true } },
      ...capabilities,
    },
    initializationOptions,
  });

  return initialized.then((response) => {
    client?.send({ jsonrpc: '2.0', method: 'initialized', params: {} });

    return response;
  });
}

export function start(
  root: string,
  initializationOptions: unknown = {},
  capabilities: Record<string, unknown> = {},
  env?: Environment,
): Promise<Message> {
  client = createClient(createServerCommand('lsp'), root, env);

  return initialize(root, initializationOptions, capabilities);
}

export function startInProcess(
  root: string,
  initializationOptions: unknown,
  leaveDelay: number,
): Promise<Message> {
  const input = new PassThrough();

  const send = (message: Record<string, unknown>): void => {
    setImmediate(() => {
      input.write(formatFrame(message));
    });
  };

  const { messages, feed, waitFor } = createInbox(send, () => '');

  const connection = createConnection(input, (text) => {
    feed(Buffer.from(text));
  });

  const { close } = createLanguageServer(connection, leaveDelay);

  connection.listen(close);

  client = {
    messages,
    send,
    waitFor,
    stderr: () => '',
    end: () => {
      input.end();
    },
    exited: Promise.resolve(null),
    close,
  };

  return initialize(root, initializationOptions, {});
}

export function request(method: string, params: unknown): Promise<Message> {
  const requestId = id;

  id += 1;
  client?.send({ jsonrpc: '2.0', id: requestId, method, params });

  return connected().waitFor((message) => message.id === requestId && message.method === undefined);
}

export function notify(method: string, params: unknown): void {
  client?.send({ jsonrpc: '2.0', method, params });
}

export function open(root: string, path: string, text: string, version = 1): string {
  const uri = pathToFileURL(join(root, path)).href;

  notify('textDocument/didOpen', {
    textDocument: { uri, languageId: 'typescript', version, text },
  });

  return uri;
}

export interface Published {
  uri: string;
  diagnostics: {
    source: string;
    code?: string;
    message: string;
    range: { start: { line: number } };
  }[];
}

function isPublished(value: unknown): value is Published {
  return isRecord(value) && typeof value['uri'] === 'string' && Array.isArray(value['diagnostics']);
}

export function diagnosticsOf(message: Message): Published | undefined {
  return message.method === 'textDocument/publishDiagnostics' && isPublished(message.params)
    ? message.params
    : undefined;
}

export async function published(
  uri: string,
  match: (params: Published) => boolean,
): Promise<Published> {
  const message = await connected().waitFor((candidate) => {
    const params = diagnosticsOf(candidate);

    return params?.uri === uri && match(params);
  });

  return diagnosticsOf(message) ?? { uri, diagnostics: [] };
}

function isAction(value: unknown): value is Action {
  return isRecord(value) && typeof value['title'] === 'string';
}

export function actionsIn(response: Message): Action[] {
  return listAt(response, 'result').filter(isAction);
}

export async function titlesOnceOffered(
  uri: string,
  range: unknown,
  wanted: string,
  attempt = 0,
): Promise<string[]> {
  const actions = await request('textDocument/codeAction', {
    textDocument: { uri },
    range,
    context: { diagnostics: [] },
  });

  const titles = actionsIn(actions).map((action) => action.title);

  if (titles.includes(wanted) || attempt >= 50) {
    return titles;
  }

  await Bun.sleep(100);

  return titlesOnceOffered(uri, range, wanted, attempt + 1);
}

export function byText(a: string, b: string): number {
  return a.localeCompare(b);
}

export function sources(params: Published): string[] {
  return params.diagnostics.map((diagnostic) =>
    `${diagnostic.source} ${diagnostic.code ?? ''}`.trim(),
  );
}

export function publishedAfter(
  mark: number,
  uri: string,
  match: (params: Published) => boolean,
): Promise<Message> {
  return connected().waitFor((message) => {
    const params = diagnosticsOf(message);

    return connected().messages.indexOf(message) >= mark && params?.uri === uri && match(params);
  });
}
