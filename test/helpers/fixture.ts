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

export type Environment = Record<string, string | undefined>;

export function createEnvironment(extra: Environment = {}): Environment {
  return {
    ...process.env,
    NODE_ENV: undefined,
    HOME: mkdtempSync(join(tmpdir(), 'zed-bun-home-')),
    XDG_CONFIG_HOME: undefined,
    NPM_CONFIG_USERCONFIG: undefined,
    npm_config_userconfig: undefined,
    BUN_CONFIG_REGISTRY: undefined,
    NPM_CONFIG_REGISTRY: undefined,
    npm_config_registry: undefined,
    ...extra,
  };
}

export function createServerCommand(mode: 'lsp' | 'dap'): string[] {
  const folder = mkdtempSync(join(tmpdir(), 'zed-bun-dist-'));
  const script = join(folder, 'zed-bun.js');
  const config = join(folder, 'zed-bun.bunfig.toml');

  cpSync(DIST, script);
  writeFileSync(config, '');

  return [process.execPath, '--no-env-file', `--config=${config}`, script, mode];
}
