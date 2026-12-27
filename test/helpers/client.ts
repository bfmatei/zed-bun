import { spawn } from 'node:child_process';

import { createFramer, formatFrame } from '../../server/wire.ts';

import { createEnvironment } from './fixture.ts';
import type { Environment } from './fixture.ts';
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

export function createInbox(
  send: Client['send'],
  stderr: Client['stderr'],
): Pick<Client, 'messages' | 'waitFor'> & { feed: (chunk: Uint8Array) => void } {
  const messages: Message[] = [];

  const waiters: { match: (message: Message) => boolean; resolve: (message: Message) => void }[] =
    [];

  const feed = createFramer((message) => {
    if (!isMessage(message)) {
      return;
    }

    messages.push(message);

    if (message.method !== undefined && message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: null });
    }

    for (const waiter of waiters.filter((candidate) => candidate.match(message))) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(message);
    }
  });

  return {
    messages,
    feed,
    waitFor: (match, timeout = 15_000) => {
      const seen = messages.find(match);

      if (seen !== undefined) {
        return Promise.resolve(seen);
      }

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out; got ${JSON.stringify(messages.slice(-5))}; stderr: ${stderr().slice(-1500)}`,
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
  };
}

export function createClient(
  command: string[],
  cwd: string,
  env: Environment = createEnvironment(),
): Client {
  const [program = 'bun', ...args] = command;
  const child = spawn(program, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let errors = '';

  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(formatFrame(message));
  };

  const { messages, feed, waitFor } = createInbox(send, () => errors);

  child.stdout.on('data', (chunk: Uint8Array) => {
    feed(chunk);
  });

  child.stderr.on('data', (chunk: Uint8Array) => {
    errors += Buffer.from(chunk).toString('utf8');
  });

  return {
    messages,
    send,
    waitFor,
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
