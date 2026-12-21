import { expect, test } from 'bun:test';

import { createFramer, formatFrame } from '../server/wire.ts';

test('a frame split across chunks, with another after it, yields both messages', () => {
  const messages: unknown[] = [];
  const feed = createFramer((message) => messages.push(message));
  const bytes = Buffer.from(formatFrame({ a: 'é' }) + formatFrame({ b: 2 }));

  feed(bytes.subarray(0, 7));
  feed(bytes.subarray(7, 22));
  feed(bytes.subarray(22));
  expect(messages).toEqual([{ a: 'é' }, { b: 2 }]);
});

test('a long frame in small chunks is read whole, once it has all arrived', () => {
  const messages: unknown[] = [];
  const feed = createFramer((message) => messages.push(message));
  const text = 'x'.repeat(200_000);
  const bytes = Buffer.from(formatFrame({ text }) + formatFrame({ next: true }));

  for (let start = 0; start < bytes.length; start += 4096) {
    feed(bytes.subarray(start, start + 4096));
  }

  expect(messages).toEqual([{ text }, { next: true }]);
});

test('a frame that is not JSON is dropped and the next one still arrives', () => {
  const messages: unknown[] = [];
  const feed = createFramer((message) => messages.push(message));

  feed(Buffer.from(`Content-Length: 3\r\n\r\nnot${formatFrame({ ok: true })}`));
  expect(messages).toEqual([{ ok: true }]);
});
