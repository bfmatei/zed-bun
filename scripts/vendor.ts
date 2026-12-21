import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const TAG = process.argv[2];
const DESTINATION = join(import.meta.dir, '..', 'vendor', 'bun');
const STAGING = `${DESTINATION}.staging`;

const FILES = [
  'packages/bun-debug-adapter-protocol/index.ts',
  'packages/bun-debug-adapter-protocol/package.json',
  'packages/bun-debug-adapter-protocol/src/debugger/adapter.ts',
  'packages/bun-debug-adapter-protocol/src/debugger/node-socket-framer.ts',
  'packages/bun-debug-adapter-protocol/src/debugger/signal.ts',
  'packages/bun-debug-adapter-protocol/src/debugger/sourcemap.ts',
  'packages/bun-debug-adapter-protocol/src/protocol/index.d.ts',
  'packages/bun-debug-adapter-protocol/src/protocol/schema.d.ts',
  'packages/bun-inspector-protocol/index.ts',
  'packages/bun-inspector-protocol/package.json',
  'packages/bun-inspector-protocol/src/inspector/index.d.ts',
  'packages/bun-inspector-protocol/src/inspector/node-socket.ts',
  'packages/bun-inspector-protocol/src/inspector/websocket.ts',
  'packages/bun-inspector-protocol/src/protocol/index.d.ts',
  'packages/bun-inspector-protocol/src/protocol/protocol.d.ts',
  'packages/bun-inspector-protocol/src/protocol/schema.d.ts',
  'packages/bun-inspector-protocol/src/protocol/jsc/index.d.ts',
  'packages/bun-inspector-protocol/src/util/preview.ts',
];

const NO_CHECK = '// @ts-nocheck: copied from oven-sh/bun, see vendor/bun/VENDOR.md\n';

const PATCHES = [
  {
    path: 'packages/bun-inspector-protocol/src/inspector/websocket.ts',
    reason:
      'Send `Ref-Event-Loop: 0` once. Before Bun 1.4.4, setting it again in `finishRequest` sends `0, 0` and the debugger keeps the program alive after it finishes.',
    from: `        finishRequest: (request: import("http").ClientRequest) => {
          request.setHeader("Ref-Event-Loop", "0");
          request.end();
        },
`,
    to: '',
  },
  {
    path: 'packages/bun-debug-adapter-protocol/src/debugger/adapter.ts',
    reason:
      'Completions in the debug console let go of the objects they read, which the adapter and Bun otherwise keep for the whole session.',
    from: '  async completions(request: DAP.CompletionsRequest): Promise<DAP.CompletionsResponse> {\n    const { text, column, frameId } = request;\n    const callFrameId = this.#getCallFrameId(frameId);\n\n    const { expression, hint } = completionToExpression(text);\n    const { result, wasThrown } = await this.evaluateInternal({\n      expression: expression || "this",\n      callFrameId,\n      objectGroup: "repl",\n    });\n\n    if (wasThrown) {\n      if (isSyntaxError(result)) {\n        return {\n          targets: [],\n        };\n      }\n      throw new Error(remoteObjectToString(result));\n    }\n\n    const variable = this.#addObject(result, {\n      objectGroup: "repl",\n      evaluateName: expression,\n    });\n\n    const properties = await this.#getProperties(variable);\n    const targets = properties\n      .filter(({ name }) => isIdentifier(name) && (!hint || name.includes(hint)))\n      .sort(variablesSortBy)\n      .map(variableToCompletionItem);\n\n    return {\n      targets,\n    };\n  }\n',
    to: '  async completions(request: DAP.CompletionsRequest): Promise<DAP.CompletionsResponse> {\n    const { text, column, frameId } = request;\n    const callFrameId = this.#getCallFrameId(frameId);\n    const objectGroup = "completions-" + crypto.randomUUID();\n\n    try {\n      const { expression, hint } = completionToExpression(text);\n      const { result, wasThrown } = await this.evaluateInternal({\n        expression: expression || "this",\n        callFrameId,\n        objectGroup,\n      });\n\n      if (wasThrown) {\n        if (isSyntaxError(result)) {\n          return {\n            targets: [],\n          };\n        }\n        throw new Error(remoteObjectToString(result));\n      }\n\n      const variable = this.#addObject(result, {\n        objectGroup,\n        evaluateName: expression,\n      });\n\n      const properties = await this.#getProperties(variable);\n      const targets = properties\n        .filter(({ name }) => isIdentifier(name) && (!hint || name.includes(hint)))\n        .sort(variablesSortBy)\n        .map(variableToCompletionItem);\n\n      return {\n        targets,\n      };\n    } finally {\n      for (const [reference, variable] of this.#variables) {\n        if (variable.objectGroup === objectGroup) {\n          this.#variables.delete(reference);\n        }\n      }\n      this.send("Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});\n    }\n  }\n',
  },
  {
    path: 'packages/bun-debug-adapter-protocol/src/debugger/adapter.ts',
    reason:
      'What the debug console, watch expressions and hovers evaluate while the program is paused is let go of when it resumes; the adapter forgets it, and Bun otherwise keeps it for the whole session.',
    from: '  ["Debugger.resumed"](): void {\n    this.#stackFrames.length = 0;\n    this.#stopped = undefined;\n    this.#exception = undefined;\n    for (const { variablesReference, objectGroup } of this.#variables.values()) {\n      if (objectGroup === "debugger") {\n        this.#variables.delete(variablesReference);\n      }\n    }\n',
    to: '  ["Debugger.resumed"](): void {\n    this.#stackFrames.length = 0;\n    this.#stopped = undefined;\n    this.#exception = undefined;\n    for (const { variablesReference, objectGroup } of this.#variables.values()) {\n      if (objectGroup === "debugger") {\n        this.#variables.delete(variablesReference);\n      }\n    }\n    this.send("Runtime.releaseObjectGroup", { objectGroup: "debugger" }).catch(() => {});\n',
  },
];

if (TAG?.startsWith('bun-v') !== true) {
  process.stderr.write('usage: bun scripts/vendor.ts bun-v<version>\n');
  process.exit(2);
}

rmSync(STAGING, { recursive: true, force: true });

try {
  const texts = await Promise.all(
    [...FILES, 'LICENSE.md'].map(async (path) => {
      const response = await fetch(`https://raw.githubusercontent.com/oven-sh/bun/${TAG}/${path}`);

      if (!response.ok) {
        throw new Error(`${path}: ${response.status}`);
      }

      return { path, text: applyPatches(path, await response.text()) };
    }),
  );

  for (const { path, text } of texts) {
    const target = join(STAGING, path.replace(/^packages\//, ''));

    mkdirSync(dirname(target), { recursive: true });

    writeFileSync(target, target.endsWith('.ts') ? NO_CHECK + text : text);
  }

  writeFileSync(join(STAGING, 'VENDOR.md'), formatVendorNotes(TAG));

  rmSync(DESTINATION, { recursive: true, force: true });

  renameSync(STAGING, DESTINATION);
} catch (error) {
  rmSync(STAGING, { recursive: true, force: true });

  throw error;
}

function applyPatches(path: string, text: string): string {
  let patched = text;

  for (const patch of PATCHES.filter((candidate) => candidate.path === path)) {
    const count = patched.split(patch.from).length - 1;

    if (count !== 1) {
      throw new Error(`${path}: the text to patch appears ${count} times, not once`);
    }

    patched = patched.replace(patch.from, () => patch.to);
  }

  return patched;
}

function formatVendorNotes(tag: string): string {
  const reasons = PATCHES.map((patch) => `- ${patch.reason}`).join('\n');

  return `# Vendored from Bun

The \`bun-debug-adapter-protocol\` and \`bun-inspector-protocol\` packages of [oven-sh/bun](https://github.com/oven-sh/bun) at \`${tag}\`, under Bun's licence in \`LICENSE.md\`. Neither package is published, so they are copied here.

The local changes are the \`@ts-nocheck\` line at the top of each TypeScript file and these patches, which \`scripts/vendor.ts\` makes:

${reasons}

To move to another release, run \`bun scripts/vendor.ts bun-v<version>\`, then \`bun run build\` and \`bun run check\`.
`;
}
