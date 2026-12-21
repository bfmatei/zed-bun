import { expect, test } from 'bun:test';

import { WebSocketDebugAdapter } from '../vendor/bun/bun-debug-adapter-protocol/index.ts';

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>;

test('completions in the debug console keep none of the objects they read', async () => {
  const adapter = new WebSocketDebugAdapter();
  const released: unknown[] = [];
  let objects = 0;

  const object = (): Record<string, unknown> => {
    objects += 1;

    return { type: 'object', objectId: `object-${objects}`, description: 'Object' };
  };

  const send: Send = (method, params) => {
    if (method === 'Runtime.releaseObjectGroup') {
      released.push(params['objectGroup']);
    }

    if (method === 'Runtime.evaluate') {
      return Promise.resolve({ result: object(), wasThrown: false });
    }

    if (method === 'Runtime.getDisplayableProperties') {
      return Promise.resolve({ properties: [{ name: 'total', value: object() }] });
    }

    return Promise.resolve({});
  };

  Object.defineProperty(adapter, 'send', { value: send });

  try {
    const completions = await Promise.all(
      Array.from({ length: 20 }, () => adapter.completions({ text: 'sum.', column: 5 })),
    );

    expect(completions.map(({ targets }) => targets.map((target) => target.label))).toEqual(
      Array.from({ length: 20 }, () => ['total']),
    );

    const references = Array.from({ length: objects + 5 }, (_, index) => index + 1);

    const left = await Promise.all(
      references.map((variablesReference) => adapter.variables({ variablesReference })),
    );

    expect(left.flatMap((response) => response.variables)).toEqual([]);
    expect(new Set(released).size).toEqual(20);
  } finally {
    adapter.close();
  }
});

test('what was evaluated while the program was paused is let go of when it resumes', () => {
  const adapter = new WebSocketDebugAdapter();
  const released: unknown[] = [];

  const send: Send = (method, params) => {
    if (method === 'Runtime.releaseObjectGroup') {
      released.push(params['objectGroup']);
    }

    return Promise.resolve({});
  };

  Object.defineProperty(adapter, 'send', { value: send });

  try {
    adapter['Debugger.resumed']();
    expect(released).toEqual(['debugger']);
  } finally {
    adapter.close();
  }
});
