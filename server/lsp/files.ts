import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

export function openPrivateFolder(name: string): string {
  const user = process.getuid?.();
  const folder = join(tmpdir(), user === undefined ? name : `${name}-${user}`);

  mkdirSync(folder, { recursive: true, mode: 0o700 });

  const found = lstatSync(folder);
  const shared = found.uid !== user || found.mode % 0o100 !== 0;

  if (!found.isDirectory() || (user !== undefined && shared)) {
    throw new Error(`${folder} is not a folder of your own, so nothing is written there`);
  }

  return folder;
}

export function readToml(path: string): unknown {
  try {
    return Bun.TOML.parse(readText(path));
  } catch {
    return undefined;
  }
}
