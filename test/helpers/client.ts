import { spawn } from 'node:child_process';

import { createFramer, formatFrame } from '../../server/wire.ts';

import { isRecord } from './read.ts';

export type Message = Record<string, unknown> & { id?: number; method?: string; params?: unknown };

export interface Client {
  messages: Message[];
  send: (message: Record<string, unknown>) => void;
  waitFor: (match: (message: Message) => boolean, timeout?: number) => Promise<Message>;
  stderr: () => string;
  end: () => void;
  exited: Promise<number | null>;
  close: () => void;
}

function isMessage(value: unknown): value is Message {
  return (
    isRecord(value) &&
    (value['id'] === undefined || typeof value['id'] === 'number') &&
    (value['method'] === undefined || typeof value['method'] === 'string')
  );
}

export function createClient(command: string[], cwd: string): Client {
  const [program = 'bun', ...args] = command;
  const child = spawn(program, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const messages: Message[] = [];

  const waiters: { match: (message: Message) => boolean; resolve: (message: Message) => void }[] =
    [];

  let errors = '';

  const feed = createFramer((message) => {
    if (!isMessage(message)) {
      return;
    }

    messages.push(message);

    if (message.method !== undefined && message.id !== undefined) {
      child.stdin.write(formatFrame({ jsonrpc: '2.0', id: message.id, result: null }));
    }

    for (const waiter of waiters.filter((candidate) => candidate.match(message))) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(message);
    }
  });

  child.stdout.on('data', (chunk: Uint8Array) => {
    feed(chunk);
  });

  child.stderr.on('data', (chunk: Uint8Array) => {
    errors += Buffer.from(chunk).toString('utf8');
  });

  return {
    messages,
    send: (message) => child.stdin.write(formatFrame(message)),
    waitFor: (match, timeout = 15_000) => {
      const seen = messages.find(match);

      if (seen !== undefined) {
        return Promise.resolve(seen);
      }

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out; got ${JSON.stringify(messages.slice(-5))}; stderr: ${errors.slice(-1500)}`,
            ),
          );
        }, timeout);

        waiters.push({
          match,
          resolve: (message) => {
            clearTimeout(timer);
            resolve(message);
          },
        });
      });
    },
    stderr: () => errors,
    end: () => {
      child.stdin.end();
    },
    exited: new Promise((resolve) => {
      child.on('exit', resolve);
    }),
    close: () => {
      child.kill();
    },
  };
}
