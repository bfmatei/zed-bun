import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Connection } from '../server/lsp/rpc.ts';
import { createLanguageServer } from '../server/lsp/server.ts';

import { createProject } from './helpers/fixture.ts';
import { HAS_LINT } from './helpers/lsp.ts';
import { at } from './helpers/read.ts';

type Handler = (params: unknown) => unknown;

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
