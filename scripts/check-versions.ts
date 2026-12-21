import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const TAG = process.argv[2];

const manifest: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const versions = {
  'package.json':
    typeof manifest === 'object' && manifest !== null && 'version' in manifest
      ? String(manifest.version)
      : '',
  'Cargo.toml': readTomlVersion('Cargo.toml'),
  'extension.toml': readTomlVersion('extension.toml'),
};

const distinct = new Set(Object.values(versions));

if (distinct.size !== 1) {
  process.stderr.write(`The versions differ: ${JSON.stringify(versions)}\n`);
  process.exit(1);
}

const [version] = distinct;

if (TAG !== undefined && TAG !== `v${version}`) {
  process.stderr.write(`The tag ${TAG} is not v${version}, the version of the extension\n`);
  process.exit(1);
}

function readTomlVersion(name: string): string {
  const parsed: unknown = Bun.TOML.parse(readFileSync(join(ROOT, name), 'utf8'));

  if (typeof parsed !== 'object' || parsed === null) {
    return '';
  }

  const table =
    'package' in parsed && typeof parsed.package === 'object' && parsed.package !== null
      ? parsed.package
      : parsed;

  return 'version' in table ? String(table.version) : '';
}
