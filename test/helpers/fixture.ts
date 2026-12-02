import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const DIST = join(import.meta.dir, '..', '..', 'dist', 'zed-bun.js');

export function createProject(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'zed-bun-test-')));

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
}

export function createServerCommand(mode: 'lsp' | 'dap'): string[] {
  const folder = mkdtempSync(join(tmpdir(), 'zed-bun-dist-'));
  const script = join(folder, 'zed-bun.js');
  const config = join(folder, 'zed-bun.bunfig.toml');

  cpSync(DIST, script);
  writeFileSync(config, '');

  return [process.execPath, `--config=${config}`, script, mode];
}
