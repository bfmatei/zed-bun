import { createTrace } from '../trace.ts';
import { createFramer, formatFrame } from '../wire.ts';

import { isRecord } from './settings.ts';

type Handler = (params: unknown) => unknown;

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface Connection {
  onRequest: (method: string, handler: Handler) => void;
  onNotification: (method: string, handler: Handler) => void;
  notify: (method: string, params?: unknown) => void;
  request: (method: string, params?: unknown) => Promise<unknown>;
  listen: (onClose: () => void) => void;
}

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

export function createConnection(
  input: NodeJS.ReadableStream,
  write: (text: string) => void,
): Connection {
  const requests = new Map<string, Handler>();
  const notifications = new Map<string, Handler>();
  const pending = new Map<number | string, Waiting>();
  let nextId = 1;

  const trace = createTrace('lsp');

  function send(message: Record<string, unknown>): void {
    const framed = { jsonrpc: '2.0', ...message };

    trace('out', framed);
    write(formatFrame(framed));
  }

  async function answer(id: unknown, method: string, params: unknown): Promise<void> {
    const handler = requests.get(method);

    if (handler === undefined) {
      send({ id, error: { code: METHOD_NOT_FOUND, message: `Unhandled method ${method}` } });

      return;
    }

    try {
      send({ id, result: (await handler(params)) ?? null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      send({ id, error: { code: INTERNAL_ERROR, message } });
    }
  }

  function dispatch(message: unknown): void {
    trace('in', message);

    if (!isRecord(message)) {
      return;
    }

    const { id, method } = message;

    if (typeof method !== 'string') {
      if (typeof id !== 'number' && typeof id !== 'string') {
        return;
      }

      const waiting = pending.get(id);

      pending.delete(id);

      const error = message['error'];

      if (isRecord(error)) {
        waiting?.reject(new Error(String(error['message'])));
      } else {
        waiting?.resolve(message['result']);
      }

      return;
    }

    if (id !== undefined) {
      void answer(id, method, message['params']);

      return;
    }

    try {
      const result = notifications.get(method)?.(message['params']);

      if (result instanceof Promise) {
        result.catch(logError);
      }
    } catch (error) {
      logError(error);
    }
  }

  return {
    onRequest: (method, handler) => {
      requests.set(method, handler);
    },
    onNotification: (method, handler) => {
      notifications.set(method, handler);
    },
    notify: (method, params) => {
      send({ method, params });
    },
    request: (method, params) => {
      const id = nextId;

      nextId += 1;
      send({ id, method, params });

      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
    },
    listen: (onClose) => {
      const feed = createFramer(dispatch);

      input.on('data', (chunk: Uint8Array) => {
        feed(chunk);
      });

      input.on('end', onClose);
    },
  };
}

export function logError(error: unknown): void {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error);

  process.stderr.write(`zed-bun: ${text}\n`);
}
