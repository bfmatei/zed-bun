import { afterEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Connection } from '../server/lsp/rpc.ts';
import { createLanguageServer } from '../server/lsp/server.ts';

import { createProject } from './helpers/fixture.ts';
import {
  BUN_PROJECT,
  connected,
  diagnosticsOf,
  HAS_CHECK,
  HAS_LINT,
  notify,
  open,
  published,
  publishedAfter,
  startInProcess,
  stopServer,
} from './helpers/lsp.ts';
import { at } from './helpers/read.ts';

type Handler = (params: unknown) => unknown;

const LEAVE_DELAY = 100;

afterEach(() => {
  stopServer();
});

function createServer(): {
  requests: Map<string, Handler>;
  notifications: Map<string, Handler>;
  close: () => void;
} {
  const requests = new Map<string, Handler>();
  const notifications = new Map<string, Handler>();

  const connection: Connection = {
    onRequest: (method, handler) => {
      requests.set(method, handler);
    },
    onNotification: (method, handler) => {
      notifications.set(method, handler);
    },
    notify: () => undefined,
    request: () => Promise.resolve(null),
    listen: () => undefined,
  };

  const { close } = createLanguageServer(connection);

  return { requests, notifications, close };
}

test.skipIf(!HAS_LINT)(
  'a fix-all asked for before an edit is withdrawn when the edit lands during the fix',
  async () => {
    const text = 'let count = 1;\nexport const same = count;\n';

    const root = createProject({
      'package.json': JSON.stringify({ name: 'fixture', private: true }),
      'bunfig.toml': '[lint]\n\n[lint.rules]\n"prefer-const" = "error"\n',
      'src/lint.ts': text,
    });

    const { requests, notifications, close } = createServer();

    const ask = (method: string, params: unknown): Promise<unknown> =>
      Promise.resolve(requests.get(method)?.(params));

    const tell = (method: string, params: unknown): void => {
      notifications.get(method)?.(params);
    };

    try {
      await ask('initialize', {
        rootUri: pathToFileURL(root).href,
        capabilities: { workspace: { workspaceEdit: { documentChanges: true } } },
        initializationOptions: { typecheck: { enabled: false }, audit: { enabled: false } },
      });

      tell('initialized', {});

      const uri = pathToFileURL(join(root, 'src/lint.ts')).href;

      tell('textDocument/didOpen', {
        textDocument: { uri, languageId: 'typescript', version: 1, text },
      });

      await ask('textDocument/hover', {
        textDocument: { uri },
        position: { line: 0, character: 0 },
      });

      const onSave = {
        textDocument: { uri },
        range: { start: { line: 0, character: 5 }, end: { line: 0, character: 5 } },
        context: { diagnostics: [], only: ['source.fixAll.bun'] },
      };

      const raced = ask('textDocument/codeAction', onSave);

      await Bun.sleep(0);

      tell('textDocument/didChange', {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: `${text}export const typed = 1;\n` }],
      });

      expect(await raced).toEqual([]);

      const settled = await ask('textDocument/codeAction', onSave);

      expect(at(settled, 0, 'edit', 'documentChanges', 0, 'textDocument', 'version')).toEqual(2);
    } finally {
      close();
    }
  },
  30_000,
);

test.skipIf(!HAS_CHECK)(
  "a file Zed's diagnostics tab opens keeps its type errors when nothing else reports them, until you edit it",
  async () => {
    const root = createProject(BUN_PROJECT);

    await startInProcess(root, { lint: { enabled: false } }, LEAVE_DELAY);

    const typesUri = pathToFileURL(join(root, 'src/types.ts')).href;

    await published(typesUri, (params) => params.diagnostics.length > 0);

    let mark = connected().messages.length;

    open(root, 'src/types.ts', BUN_PROJECT['src/types.ts']);
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length === 0);
    mark = connected().messages.length;
    notify('textDocument/didClose', { textDocument: { uri: typesUri } });
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length > 0);
    mark = connected().messages.length;
    open(root, 'src/types.ts', BUN_PROJECT['src/types.ts']);
    await Bun.sleep(LEAVE_DELAY * 5);

    const withdrawn = connected()
      .messages.slice(mark)
      .filter((message) => diagnosticsOf(message)?.uri === typesUri);

    expect(withdrawn).toEqual([]);
    mark = connected().messages.length;

    notify('textDocument/didChange', {
      textDocument: { uri: typesUri, version: 2 },
      contentChanges: [{ text: `${BUN_PROJECT['src/types.ts']}\n` }],
    });

    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length === 0);
  },
  30_000,
);

test.skipIf(!HAS_CHECK)(
  'a file the diagnostics tab kept is left to the editor again once its type errors are fixed',
  async () => {
    const root = createProject(BUN_PROJECT);

    await startInProcess(root, { lint: { enabled: false } }, LEAVE_DELAY);

    const path = join(root, 'src/types.ts');
    const typesUri = pathToFileURL(path).href;
    const changed = { changes: [{ uri: typesUri, type: 2 }] };

    await published(typesUri, (params) => params.diagnostics.length > 0);

    const begin = connected().messages.length;
    let mark = begin;

    open(root, 'src/types.ts', BUN_PROJECT['src/types.ts']);
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length === 0);
    mark = connected().messages.length;
    notify('textDocument/didClose', { textDocument: { uri: typesUri } });
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length > 0);
    mark = connected().messages.length;
    writeFileSync(path, 'export const total: number = 1;\n');
    notify('workspace/didChangeWatchedFiles', changed);
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length === 0);
    mark = connected().messages.length;
    writeFileSync(path, BUN_PROJECT['src/types.ts']);
    notify('workspace/didChangeWatchedFiles', changed);
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length > 0);
    mark = connected().messages.length;
    open(root, 'src/types.ts', BUN_PROJECT['src/types.ts']);
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length === 0);

    const shown = connected()
      .messages.slice(begin)
      .flatMap((message) => {
        const params = diagnosticsOf(message);

        return params?.uri === typesUri ? [params.diagnostics.length > 0] : [];
      })
      .filter((errors, index, all) => errors !== all[index - 1]);

    expect(shown).toEqual([false, true, false, true, false]);
  },
  30_000,
);
