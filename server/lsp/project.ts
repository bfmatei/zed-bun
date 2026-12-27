import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import { isRecord } from './settings.ts';
import type { Toggle } from './settings.ts';

export interface Project {
  root: string;
  bun: boolean;
  lockfile: boolean;
  lintConfig: boolean;
  fmtConfig: boolean;
  tsconfig: boolean;
  references: boolean;
}

const BUN_MARKERS = ['bun.lock', 'bun.lockb', 'bunfig.toml'];

export function readProject(root: string): Project {
  const tsconfig = readJsonc(join(root, 'tsconfig.json'));

  return {
    root,
    bun:
      BUN_MARKERS.some((name) => existsSync(join(root, name))) ||
      readPackageManager(root).startsWith('bun@'),
    lockfile: existsSync(join(root, 'bun.lock')),
    lintConfig: readTableConfig(root, 'lint'),
    fmtConfig: readTableConfig(root, 'fmt'),
    tsconfig: existsSync(join(root, 'tsconfig.json')),
    references:
      isRecord(tsconfig) &&
      Array.isArray(tsconfig['references']) &&
      tsconfig['references'].length > 0,
  };
}

export function findTestFolder(root: string, path: string): string {
  let folder = dirname(path);

  while (folder.startsWith(`${root}${sep}`)) {
    if (readTableConfig(folder, 'test')) {
      return folder;
    }

    folder = dirname(folder);
  }

  return root;
}

export function readCoverageDir(root: string): string {
  const fallback = join(root, 'coverage');
  const text = readText(join(root, 'bunfig.toml'));

  if (text === undefined) {
    return fallback;
  }

  try {
    const parsed: unknown = Bun.TOML.parse(text);
    const test = isRecord(parsed) ? parsed['test'] : undefined;
    const directory = isRecord(test) ? test['coverageDir'] : undefined;

    return typeof directory === 'string' && directory !== '' ? resolve(root, directory) : fallback;
  } catch {
    return fallback;
  }
}

export function isOn(toggle: Toggle, detected: boolean): boolean {
  return toggle === 'auto' ? detected : toggle;
}

function readPackageManager(root: string): string {
  const manifest = readJsonc(join(root, 'package.json'));
  const value = isRecord(manifest) ? manifest['packageManager'] : undefined;

  return typeof value === 'string' ? value : '';
}

function readTableConfig(root: string, table: 'lint' | 'fmt' | 'test'): boolean {
  const text = readText(join(root, 'bunfig.toml'));

  if (text === undefined) {
    return false;
  }

  try {
    const parsed: unknown = Bun.TOML.parse(text);

    return isRecord(parsed) && table in parsed;
  } catch {
    return new RegExp(String.raw`^\s*\[\s*"?${table}\b`, 'm').test(text);
  }
}

function readJsonc(path: string): unknown {
  const text = readText(path);

  if (text === undefined) {
    return undefined;
  }

  try {
    return Bun.JSONC.parse(text);
  } catch {
    return undefined;
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}
