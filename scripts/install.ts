import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

const ROOT = join(import.meta.dir, '..');
const RELEASES = 'https://github.com/bfmatei/zed-bun/releases/download';
const INSTALLED = join(homedir(), 'Library/Application Support/Zed/extensions/installed');
const DESTINATION = join(INSTALLED, 'bun');
const WORK = join(ROOT, 'target', 'install');
const SOURCE = join(WORK, 'source');
const BUILD = join(WORK, 'build');
const PACKAGE = join(WORK, 'bun');
const SOURCES = ['Cargo.toml', 'Cargo.lock', 'extension.toml', 'debug_adapter_schemas', 'src'];
const TAG = process.argv[2] ?? `v${readVersion(join(ROOT, 'extension.toml'))}`;

if (!/^v\d+\.\d+\.\d+$/.test(TAG)) {
  process.stderr.write('usage: bun scripts/install.ts [v<version>]\n');
  process.exit(2);
}

if (process.platform !== 'darwin') {
  process.stderr.write('The install knows where Zed keeps its extensions on macOS alone\n');
  process.exit(1);
}

const release = await fetch(`${RELEASES}/${TAG}/zed-bun.js`, { method: 'HEAD' });

if (!release.ok) {
  process.stderr.write(`The release ${TAG} has no zed-bun.js for the extension to download\n`);
  process.exit(1);
}

rmSync(SOURCE, { recursive: true, force: true });
rmSync(PACKAGE, { recursive: true, force: true });
mkdirSync(SOURCE, { recursive: true });
await $`git archive ${TAG} ${SOURCES} | tar -x -f - -C ${SOURCE}`.cwd(ROOT);
await $`cargo build --release --target wasm32-wasip2 --target-dir ${BUILD}`.cwd(SOURCE);
mkdirSync(PACKAGE);

cpSync(join(SOURCE, 'debug_adapter_schemas'), join(PACKAGE, 'debug_adapter_schemas'), {
  recursive: true,
});

cpSync(join(BUILD, 'wasm32-wasip2', 'release', 'zed_bun.wasm'), join(PACKAGE, 'extension.wasm'));

writeFileSync(
  join(PACKAGE, 'extension.toml'),
  `${readFileSync(join(SOURCE, 'extension.toml'), 'utf8').trimEnd()}

[lib]
kind = "Rust"
version = "${readApiVersion(join(SOURCE, 'Cargo.lock'))}"
`,
);

mkdirSync(INSTALLED, { recursive: true });
remove(DESTINATION);
renameSync(PACKAGE, DESTINATION);
process.stdout.write(`Installed Bun ${TAG} in Zed: ${DESTINATION}\n`);

function readVersion(path: string): string {
  const manifest: unknown = Bun.TOML.parse(readFileSync(path, 'utf8'));

  return typeof manifest === 'object' && manifest !== null && 'version' in manifest
    ? String(manifest.version)
    : '';
}

function readApiVersion(path: string): string {
  const lock: unknown = Bun.TOML.parse(readFileSync(path, 'utf8'));

  const packages: unknown[] =
    typeof lock === 'object' && lock !== null && 'package' in lock && Array.isArray(lock.package)
      ? lock.package
      : [];

  const api = packages.find(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'name' in entry &&
      entry.name === 'zed_extension_api',
  );

  if (typeof api !== 'object' || api === null || !('version' in api)) {
    throw new Error(`${path} has no zed_extension_api`);
  }

  return String(api.version);
}

function remove(path: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });

  if (stat === undefined) {
    return;
  }

  if (stat.isSymbolicLink()) {
    unlinkSync(path);

    return;
  }

  rmSync(path, { recursive: true });
}
