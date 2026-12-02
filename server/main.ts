import './quiet-console.ts';

import { runDebugAdapter } from './dap/adapter.ts';
import { runLanguageServer } from './lsp/server.ts';

const MODE = process.argv[2];

if (MODE === 'lsp') {
  runLanguageServer();
} else if (MODE === 'dap') {
  runDebugAdapter();
} else {
  process.stderr.write('usage: zed-bun.js lsp|dap\n');
  process.exit(2);
}
