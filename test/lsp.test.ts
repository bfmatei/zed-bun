import { afterEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createProject } from './helpers/fixture.ts';
import {
  actionsIn,
  BUN_PROJECT,
  byText,
  connected,
  diagnosticsOf,
  HAS_AOT,
  HAS_CHECK,
  HAS_FMT,
  HAS_FRAMES,
  HAS_LINT,
  notify,
  open,
  published,
  publishedAfter,
  QUIET,
  request,
  sources,
  start,
  stopServer,
  titlesOnceOffered,
} from './helpers/lsp.ts';
import { at, listAt, textAt } from './helpers/read.ts';

afterEach(() => {
  stopServer();
});

test('only missing tools that the project requests produce a warning', async () => {
  const root = createProject(BUN_PROJECT);

  await start(root, { typecheck: { aot: ['src/lint.ts'] } });

  const uri = open(root, 'bunfig.toml', BUN_PROJECT['bunfig.toml']);

  const hover = await request('textDocument/hover', {
    textDocument: { uri },
    position: { line: 3, character: 2 },
  });

  expect(textAt(hover, 'result', 'contents', 'value').startsWith('**eqeqeq**')).toEqual(HAS_LINT);

  const missing = [
    ...(HAS_LINT ? [] : ['bun lint']),
    ...(HAS_CHECK ? [] : ['bun check']),
    ...(HAS_CHECK && !HAS_AOT ? ['bun check --aot'] : []),
  ];

  const warnings = connected().messages.filter(
    (message) => message.method === 'window/showMessage',
  );

  expect(warnings.map((message) => textAt(message.params, 'message'))).toEqual(
    missing.length === 0
      ? []
      : [
          `Bun ${Bun.version} lacks ${missing.join(', ')}. Use Bun 1.5.0 or later to enable all features.`,
        ],
  );
  expect(await Bun.file(join(root, 'ran')).exists()).toEqual(false);
}, 30_000);

test.skipIf(!HAS_CHECK)(
  'type errors are left to the editor while a file is open',
  async () => {
    const root = createProject({
      ...BUN_PROJECT,
      'tsconfig.json': '{"files":["src/lint.ts"]}',
      'tsconfig.app.json': BUN_PROJECT['tsconfig.json'],
    });

    await start(root, { lint: { enabled: false }, typecheck: { project: 'tsconfig.app.json' } });

    const typesUri = pathToFileURL(join(root, 'src/types.ts')).href;
    const types = await published(typesUri, (params) => params.diagnostics.length > 0);

    expect(sources(types)).toEqual(['bun check TS2322']);
    expect(await Bun.file(join(root, 'ran')).exists()).toEqual(false);

    open(root, 'src/types.ts', BUN_PROJECT['src/types.ts']);
    await published(typesUri, (params) => params.diagnostics.length === 0);

    const mark = connected().messages.length;

    notify('textDocument/didClose', { textDocument: { uri: typesUri } });
    await publishedAfter(mark, typesUri, (params) => params.diagnostics.length > 0);

    const closed = connected().messages.length;

    notify('workspace/didChangeConfiguration', { settings: { typecheck: { enabled: false } } });
    await publishedAfter(closed, typesUri, (params) => params.diagnostics.length === 0);
  },
  30_000,
);

test.skipIf(!HAS_LINT)(
  'lint checks closed files and offers fixes while editing',
  async () => {
    const root = createProject(BUN_PROJECT);

    await start(root, QUIET);

    const closedLint = await published(
      pathToFileURL(join(root, 'src/lint.ts')).href,
      (params) => params.diagnostics.length === 2,
    );

    expect(sources(closedLint).toSorted(byText)).toEqual([
      'bun lint eqeqeq',
      'bun lint prefer-const',
    ]);

    const lintText = BUN_PROJECT['src/lint.ts'];
    const lintUri = open(root, 'src/lint.ts', lintText);
    const lint = await published(lintUri, (params) => params.diagnostics.length === 2);

    expect(sources(lint).toSorted()).toEqual(['bun lint eqeqeq', 'bun lint prefer-const']);

    const atConst = { start: { line: 0, character: 5 }, end: { line: 0, character: 5 } };
    const titles = await titlesOnceOffered(lintUri, atConst, 'Fix this prefer-const problem');

    expect(titles).toEqual([
      'Fix this prefer-const problem',
      'Disable prefer-const for this line',
      'Fix all auto-fixable bun lint problems',
      'Fix all bun lint problems, suggestions included',
    ]);

    const blank = await request('textDocument/codeAction', {
      textDocument: { uri: lintUri },
      range: { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } },
      context: { diagnostics: [] },
    });

    expect(blank['result']).toEqual([]);

    const fixAll = await request('textDocument/codeAction', {
      textDocument: { uri: lintUri },
      range: atConst,
      context: { diagnostics: [], only: ['source.fixAll.bun'] },
    });

    const action = at(fixAll, 'result', 0);

    expect(at(action, 'kind')).toEqual('source.fixAll.bun');

    expect(at(action, 'edit', 'changes', lintUri, 0, 'newText')).toEqual(
      "const count = 1;\nexport const same = count == Number('1');\n",
    );

    notify('textDocument/didChange', {
      textDocument: { uri: lintUri, version: 2 },
      contentChanges: [{ text: "const count = 1;\nexport const same = count === Number('1');\n" }],
    });

    await published(lintUri, (params) => params.diagnostics.length === 0);
  },
  30_000,
);

test('a test run marks failures, opens its report and keeps the results of other tests', async () => {
  const root = createProject(BUN_PROJECT);

  await start(root, { ...QUIET, lint: { enabled: false } });

  const testUri = pathToFileURL(join(root, 'tests/math.test.ts')).href;
  const failureLine = HAS_FRAMES ? 7 : 6;

  open(root, 'tests/math.test.ts', BUN_PROJECT['tests/math.test.ts']);

  const outsideTests = await request('textDocument/codeAction', {
    textDocument: { uri: testUri },
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    context: { diagnostics: [] },
  });

  expect(outsideTests['result']).toEqual([]);

  const testActions = await request('textDocument/codeAction', {
    textDocument: { uri: testUri },
    range: { start: { line: 3, character: 4 }, end: { line: 3, character: 4 } },
    context: { diagnostics: [] },
  });

  const run = actionsIn(testActions).find(
    (candidate) => candidate.title === 'Run the tests in this file',
  );

  expect(at(run, 'command')).toEqual({
    title: 'Run the tests in this file',
    command: 'bun.runTests',
    arguments: [testUri],
  });

  await request('workspace/executeCommand', { command: 'bun.runTests', arguments: [testUri] });

  const failures = await published(testUri, (params) => params.diagnostics.length > 0);

  expect(
    failures.diagnostics.map((diagnostic) => [diagnostic.source, diagnostic.range.start.line]),
  ).toEqual([['bun test', failureLine]]);

  const summary = await connected().waitFor((message) => message.method === 'window/showMessage');

  expect(textAt(summary.params, 'message')).toEqual(
    'bun test tests/math.test.ts: 1 passed, 1 failed',
  );

  const reportActions = await request('textDocument/codeAction', {
    textDocument: { uri: testUri },
    range: { start: { line: 3, character: 4 }, end: { line: 3, character: 4 } },
    context: { diagnostics: [] },
  });

  const openReport = actionsIn(reportActions).find(
    (candidate) => candidate.title === 'Open the test report',
  );

  expect(at(openReport, 'command', 'command')).toEqual('bun.openTestReport');

  await request('workspace/executeCommand', {
    command: 'bun.openTestReport',
    arguments: [testUri],
  });

  const shown = await connected().waitFor((message) => message.method === 'window/showDocument');
  const reportUri = textAt(shown.params, 'uri');

  expect(reportUri.startsWith(pathToFileURL(root).href)).toEqual(false);

  const reportText = await Bun.file(new URL(reportUri)).text();

  expect(reportText.split('\n').slice(0, 3)).toEqual([
    '# bun test tests/math.test.ts',
    '',
    reportText.split('\n')[2] ?? '',
  ]);

  expect(reportText.split('\n')[2]?.startsWith('**1 passed, 1 failed**')).toEqual(true);
  expect(reportText.includes('### subtracts')).toEqual(true);

  const inAdds = { start: { line: 3, character: 4 }, end: { line: 3, character: 4 } };

  const oneTest = await request('textDocument/codeAction', {
    textDocument: { uri: testUri },
    range: inAdds,
    context: { diagnostics: [] },
  });

  const runAdds = actionsIn(oneTest).find((candidate) =>
    candidate.title.startsWith('Run this test'),
  );

  expect(at(runAdds, 'command', 'arguments')).toEqual([testUri, { names: ['adds'], block: false }]);

  await request('workspace/executeCommand', {
    command: 'bun.runTests',
    arguments: [testUri, 'adds'],
  });

  const single = await connected().waitFor(
    (message) =>
      message.method === 'window/logMessage' &&
      textAt(message.params, 'message').includes('-t "adds"'),
  );

  expect(textAt(single.params, 'message')).toEqual(
    'bun test tests/math.test.ts -t "adds": 1 passed, 0 failed',
  );

  const stillFailing = connected()
    .messages.map(diagnosticsOf)
    .findLast((params) => params?.uri === testUri);

  expect(stillFailing?.diagnostics.map((diagnostic) => diagnostic.range.start.line)).toEqual([
    failureLine,
  ]);

  const progress = connected().messages.filter((message) => message.method === '$/progress');

  const kinds = (kind: string): string[] =>
    progress
      .filter((message) => at(message.params, 'value', 'kind') === kind)
      .map((message) => String(at(message.params, 'token')));

  expect(kinds('begin').length).toBeGreaterThan(0);
  expect(kinds('end').toSorted(byText)).toEqual(kinds('begin').toSorted(byText));
}, 60_000);

test.skipIf(!HAS_LINT)(
  'a broken bunfig.toml is shown once, where it is broken',
  async () => {
    const root = createProject({ ...BUN_PROJECT, 'bunfig.toml': '[lint\nrules = 1\n' });

    await start(root, { typecheck: { enabled: false } });
    open(root, 'src/lint.ts', BUN_PROJECT['src/lint.ts']);

    const bunfigUri = pathToFileURL(join(root, 'bunfig.toml')).href;
    const broken = await published(bunfigUri, (params) => params.diagnostics.length > 0);

    expect(
      broken.diagnostics.map((diagnostic) => [diagnostic.source, diagnostic.range.start.line]),
    ).toEqual([['bun lint', 0]]);
  },
  30_000,
);

test.skipIf(!HAS_LINT)(
  'bunfig.toml completes and explains rule names, and an unknown rule is caught on disk',
  async () => {
    const root = createProject({
      ...BUN_PROJECT,
      'bunfig.toml': '[lint]\n\n[lint.rules]\neqeqeq = "error"\n"eqeqeqq" = "error"\n',
    });

    await start(root, { typecheck: { enabled: false } });

    const bunfigUri = pathToFileURL(join(root, 'bunfig.toml')).href;
    const unknown = await published(bunfigUri, (params) => params.diagnostics.length > 0);

    expect(
      unknown.diagnostics.map((diagnostic) => [diagnostic.range.start.line, diagnostic.message]),
    ).toEqual([[4, 'error: Unknown rule "eqeqeqq" Did you mean "eqeqeq"?']]);

    const text = '[lint]\n\n[lint.rules]\neqeqeq = "error"\n"@typescript-eslint/array-t\n';

    open(root, 'bunfig.toml', text);

    const completion = await request('textDocument/completion', {
      textDocument: { uri: bunfigUri },
      position: { line: 4, character: 27 },
    });

    const arrayType = listAt(completion, 'result', 'items').find(
      (item) => at(item, 'label') === '@typescript-eslint/array-type',
    );

    expect(at(arrayType, 'textEdit', 'newText')).toEqual('"@typescript-eslint/array-type"');

    const hover = await request('textDocument/hover', {
      textDocument: { uri: bunfigUri },
      position: { line: 3, character: 2 },
    });

    const contents = textAt(hover, 'result', 'contents', 'value');

    expect(contents.split('\n')[0]).toEqual('**eqeqeq**');
  },
  30_000,
);

test.skipIf(!HAS_AOT)(
  'the entry points bun compile builds are checked for what it would report',
  async () => {
    const root = createProject({
      ...BUN_PROJECT,
      'src/entry.ts':
        "const name = 'x' + String(Math.random());\nawait import(name);\nexport {};\n",
    });

    await start(root, { lint: { enabled: false }, typecheck: { aot: ['src/entry.ts'] } });

    const entryUri = pathToFileURL(join(root, 'src/entry.ts')).href;

    open(
      root,
      'src/entry.ts',
      "const name = 'x' + String(Math.random());\nawait import(name);\nexport {};\n",
    );

    const aot = await published(entryUri, (params) => params.diagnostics.length > 0);

    expect(sources(aot)).toEqual(['bun check --aot TS100064']);
    expect(aot.diagnostics[0]?.range.start.line).toEqual(1);
  },
  30_000,
);

test('only the built-in formatter can change a file or a selection', async () => {
  const root = createProject({ ...BUN_PROJECT, 'bunfig.toml': '[fmt]\nsingleQuote = true\n' });

  await start(root, QUIET);

  const uri = open(root, 'src/format.ts', 'const a = {b:"1"}\nconst c = {d:2}\n');
  const params = { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } };
  const formatted = await request('textDocument/formatting', params);

  const ranged = await request('textDocument/rangeFormatting', {
    ...params,
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 15 } },
  });

  expect(at(formatted, 'result', 0, 'newText')).toEqual(
    HAS_FMT ? "const a = { b: '1' };\nconst c = { d: 2 };\n" : undefined,
  );

  expect(at(ranged, 'result', 0, 'newText')).toEqual(
    HAS_FMT ? 'const a = {b:"1"}\nconst c = { d: 2 };\n' : undefined,
  );

  expect(await Bun.file(join(root, 'ran')).exists()).toEqual(false);
}, 30_000);

test('Bun Shell gets its tokens and coverage is written where bun test writes it', async () => {
  const root = createProject({
    ...BUN_PROJECT,
    'bunfig.toml': '[test]\ncoverageDir = "out/coverage"\n',
    'src/math.ts': `export function add(a: number, b: number): number {
  return a + b;
}

export function sub(a: number, b: number): number {
  return a - b;
}
`,
    'tests/cov.test.ts': `import { expect, test } from 'bun:test';
import { add } from '../src/math.ts';

test('adds', () => {
  expect(add(1, 2)).toBe(3);
});
`,
  });

  await start(root, { typecheck: { enabled: false } });

  const shellUri = open(root, 'src/shell.ts', 'await $`ls -la`;\n');

  const tokens = await request('textDocument/semanticTokens/full', {
    textDocument: { uri: shellUri },
  });

  expect(at(tokens, 'result', 'data')).toEqual([0, 8, 2, 0, 0, 0, 3, 3, 1, 0]);

  const testUri = pathToFileURL(join(root, 'tests/cov.test.ts')).href;

  await request('workspace/executeCommand', { command: 'bun.runCoverage', arguments: [testUri] });

  const summary = await connected().waitFor(
    (message) =>
      message.method === 'window/showMessage' &&
      textAt(message.params, 'message').startsWith('bun test --coverage'),
  );

  const lcov = await Bun.file(join(root, 'out/coverage/lcov.info')).text();
  const lines = Number(/^LF:(\d+)/m.exec(lcov)?.[1]);
  const hits = Number(/^LH:(\d+)/m.exec(lcov)?.[1]);
  const share = ((hits / lines) * 100).toFixed(1);

  expect(lcov).toContain('SF:src/math.ts');

  expect(textAt(summary.params, 'message')).toEqual(
    `bun test --coverage tests/cov.test.ts: ${share}% of lines ran, in 1 file. Written to out/coverage/lcov.info.`,
  );

  const missingUri = pathToFileURL(join(root, 'tests/missing.test.ts')).href;

  await request('workspace/executeCommand', {
    command: 'bun.runCoverage',
    arguments: [missingUri],
  });

  const missing = await connected().waitFor(
    (message) =>
      message.method === 'window/showMessage' &&
      textAt(message.params, 'message').startsWith('bun test --coverage tests/missing.test.ts'),
  );

  expect(at(missing.params, 'type')).toEqual(1);
  expect(textAt(missing.params, 'message')).not.toContain('of lines ran');
  expect(await Bun.file(join(root, 'out/coverage/lcov.info')).text()).toEqual(lcov);
}, 30_000);

test('package.json shows what the install lacks, what is deprecated and what is newer, from the registry', async () => {
  const asked: string[] = [];

  const registry = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);

      asked.push(decodeURIComponent(pathname));

      if (pathname === '/-/package/minimist/dist-tags') {
        return Response.json({ latest: '1.2.8' });
      }

      if (pathname === '/minimist/1.2.0') {
        return Response.json({ version: '1.2.0' });
      }

      if (pathname === '/-/package/request/dist-tags') {
        return Response.json({ latest: '2.88.2' });
      }

      if (pathname === '/request/2.88.2') {
        return Response.json({ version: '2.88.2', deprecated: 'request has been deprecated' });
      }

      return new Response('not found', { status: 404 });
    },
  });

  try {
    const manifest =
      '{\n  "name": "fixture",\n  "dependencies": {\n    "minimist": "^1.2.0",\n    "request": "2.88.2",\n    "missing": "1.0.0"\n  }\n}\n';

    const root = createProject({
      ...BUN_PROJECT,
      'bunfig.toml': `[install]\nregistry = "http://127.0.0.1:${registry.port}/"\n`,
      'package.json': manifest,
      'bun.lock': JSON.stringify({
        lockfileVersion: 1,
        workspaces: {
          '': {
            name: 'fixture',
            dependencies: { minimist: '^1.2.0', request: '2.88.2', missing: '1.0.0' },
          },
        },
        packages: {
          minimist: ['minimist@1.2.0', '', {}, 'sha'],
          request: ['request@2.88.2', '', {}, 'sha'],
        },
      }),
    });

    await start(root, {
      typecheck: { enabled: false },
      lint: { enabled: false },
      audit: { enabled: false },
    });

    const packageUri = pathToFileURL(join(root, 'package.json')).href;
    const found = await published(packageUri, (params) => params.diagnostics.length === 3);

    expect(
      found.diagnostics.map((diagnostic) => [
        diagnostic.source,
        diagnostic.range.start.line,
        diagnostic.message,
      ]),
    ).toEqual([
      ['npm', 3, '1.2.8 is the latest version; 1.2.0 is installed.'],
      ['npm', 4, 'request 2.88.2 is deprecated: request has been deprecated'],
      ['bun install', 5, 'missing is not in bun.lock: run bun install.'],
    ]);

    expect(asked.toSorted()).toEqual([
      '/-/package/minimist/dist-tags',
      '/-/package/request/dist-tags',
      '/minimist/1.2.0',
      '/request/2.88.2',
    ]);

    open(root, 'package.json', manifest);

    const onMinimist = await request('textDocument/codeAction', {
      textDocument: { uri: packageUri },
      range: { start: { line: 3, character: 8 }, end: { line: 3, character: 8 } },
      context: { diagnostics: [] },
    });

    const update = at(onMinimist, 'result', 0);

    expect([at(update, 'title'), at(update, 'edit', 'changes', packageUri, 0, 'newText')]).toEqual([
      'Update minimist to ^1.2.8',
      '^1.2.8',
    ]);
  } finally {
    await registry.stop(true);
  }
}, 30_000);

test.skipIf(!HAS_CHECK)(
  "a file Zed's diagnostics tab opens keeps its type errors when nothing else reports them, until you edit it",
  async () => {
    const root = createProject(BUN_PROJECT);

    await start(root, { lint: { enabled: false } });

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
    await Bun.sleep(3000);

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

    await start(root, { lint: { enabled: false } });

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

test("a describe block's run marks each of its failing tests, and a test in it runs by its whole name", async () => {
  const suite = `import { describe, expect, test } from 'bun:test';

describe('maths', () => {
  test('adds', () => {
    expect(1 + 1).toBe(3);
  });

  test('subtracts', () => {
    expect(2 - 1).toBe(2);
  });
});

test('adds', () => {
  expect(1).toBe(1);
});
`;

  const root = createProject({ ...BUN_PROJECT, 'tests/suite.test.ts': suite });

  await start(root, { lint: { enabled: false }, typecheck: { enabled: false } });

  const uri = open(root, 'tests/suite.test.ts', suite);

  const actions = await request('textDocument/codeAction', {
    textDocument: { uri },
    range: { start: { line: 4, character: 4 }, end: { line: 4, character: 4 } },
    context: { diagnostics: [] },
  });

  const titles = actionsIn(actions).map((action) => action.title);

  expect(titles.slice(0, 4)).toEqual([
    'Run this test: maths > adds',
    'Run the tests in this describe block: maths',
    'Run the tests in this file',
    'Open the test report',
  ]);

  const block = actionsIn(actions)[1];

  await request('workspace/executeCommand', {
    command: 'bun.runTests',
    arguments: at(block, 'command', 'arguments'),
  });

  const marked = await published(uri, (params) => params.diagnostics.length === 2);

  expect(
    marked.diagnostics.map((diagnostic) => [
      diagnostic.range.start.line,
      diagnostic.message.split(':')[0],
    ]),
  ).toEqual([
    [HAS_FRAMES ? 4 : 3, 'maths > adds'],
    [HAS_FRAMES ? 8 : 7, 'maths > subtracts'],
  ]);

  const summary = await connected().waitFor(
    (message) =>
      message.method === 'window/logMessage' &&
      textAt(message.params, 'message').includes('-t "maths"'),
  );

  expect(textAt(summary.params, 'message')).toEqual(
    'bun test tests/suite.test.ts -t "maths": 0 passed, 2 failed',
  );
}, 30_000);

test('outside a Bun project the server stays idle until told otherwise', async () => {
  const { 'bunfig.toml': _bunfig, ...plain } = BUN_PROJECT;
  const root = createProject(plain);

  await start(root);

  const lintUri = open(root, 'src/lint.ts', BUN_PROJECT['src/lint.ts']);

  await Bun.sleep(1500);

  expect(
    connected().messages.filter((message) => message.method === 'textDocument/publishDiagnostics'),
  ).toEqual([]);

  notify('workspace/didChangeConfiguration', { settings: { lint: { enabled: true } } });

  const result = await connected().waitFor(
    (message) => message.method === 'window/showMessage' || diagnosticsOf(message)?.uri === lintUri,
  );

  const lint = diagnosticsOf(result);

  expect(lint === undefined ? textAt(result.params, 'message') : sources(lint)).toEqual(
    HAS_LINT
      ? ['bun lint prefer-const']
      : `Bun ${Bun.version} lacks bun lint. Use Bun 1.5.0 or later to enable all features.`,
  );

  expect(await Bun.file(join(root, 'ran')).exists()).toEqual(false);
}, 30_000);

test.skipIf(!HAS_LINT)(
  'the editor watches the files, and a [lint] table added to bunfig.toml turns lint on',
  async () => {
    const root = createProject({ ...BUN_PROJECT, 'bunfig.toml': '[fmt]\nsingleQuote = true\n' });

    await start(root, QUIET, {
      workspace: {
        didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true },
      },
    });

    const registration = await connected().waitFor(
      (message) => message.method === 'client/registerCapability',
    );

    const [watch] = listAt(registration.params, 'registrations');

    expect(at(watch, 'method')).toEqual('workspace/didChangeWatchedFiles');

    expect(
      listAt(watch, 'registerOptions', 'watchers').map((watcher) =>
        at(watcher, 'globPattern', 'pattern'),
      ),
    ).toContain('**/bunfig.toml');

    await connected().waitFor(
      (message) =>
        message.method === 'window/logMessage' &&
        textAt(message.params, 'message').includes('lint off'),
    );

    writeFileSync(join(root, 'bunfig.toml'), BUN_PROJECT['bunfig.toml']);

    notify('workspace/didChangeWatchedFiles', {
      changes: [{ uri: pathToFileURL(join(root, 'bunfig.toml')).href, type: 2 }],
    });

    const lint = await published(
      pathToFileURL(join(root, 'src/lint.ts')).href,
      (params) => params.diagnostics.length === 2,
    );

    expect(sources(lint).toSorted(byText)).toEqual(['bun lint eqeqeq', 'bun lint prefer-const']);
  },
  30_000,
);

test.skipIf(!HAS_LINT)(
  'a fix of the text before an edit is never offered for the text after it',
  async () => {
    const root = createProject(BUN_PROJECT);

    await start(root, QUIET, { workspace: { workspaceEdit: { documentChanges: true } } });

    const text = BUN_PROJECT['src/lint.ts'];
    const uri = open(root, 'src/lint.ts', text);

    await published(uri, (params) => params.diagnostics.length === 2);

    const onSave = {
      textDocument: { uri },
      range: { start: { line: 0, character: 5 }, end: { line: 0, character: 5 } },
      context: { diagnostics: [], only: ['source.fixAll.bun'] },
    };

    const raced = request('textDocument/codeAction', onSave);

    await Bun.sleep(1);

    notify('textDocument/didChange', {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: `${text}export const typed = 1;\n` }],
    });

    const offered = listAt(await raced, 'result').map((action) => {
      const change = at(action, 'edit', 'documentChanges', 0);

      return (
        at(change, 'textDocument', 'version') === 2 &&
        textAt(change, 'edits', 0, 'newText').includes('typed')
      );
    });

    expect(offered.every(Boolean)).toEqual(true);

    const settled = await request('textDocument/codeAction', onSave);
    const change = at(settled, 'result', 0, 'edit', 'documentChanges', 0);

    expect(at(change, 'textDocument')).toEqual({ uri, version: 2 });

    expect(at(change, 'edits', 0, 'newText')).toEqual(
      "const count = 1;\nexport const same = count == Number('1');\nexport const typed = 1;\n",
    );
  },
  30_000,
);

test.skipIf(!HAS_LINT)(
  'completion in a bunfig.toml that starts with a blank line answers, and the server goes on',
  async () => {
    const root = createProject(BUN_PROJECT);

    await start(root, QUIET);

    const uri = open(root, 'bunfig.toml', '\nlint\n[lint.rules]\n');

    const completion = await request('textDocument/completion', {
      textDocument: { uri },
      position: { line: 1, character: 4 },
    });

    expect(completion['result']).toEqual(null);

    const hover = await request('textDocument/hover', {
      textDocument: { uri },
      position: { line: 0, character: 0 },
    });

    expect(hover['result']).toEqual(null);
  },
  30_000,
);
