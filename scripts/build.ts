import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const PACKAGE = /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/;
const LICENCE = /^licen[cs]e(?:\.|$)/i;

process.chdir(ROOT);

const { metafile, outputs } = await Bun.build({
  entrypoints: ['server/main.ts'],
  target: 'bun',
  metafile: true,
});

const packages = new Set(
  Object.keys(metafile?.inputs ?? {}).flatMap((path) => PACKAGE.exec(path)?.[0] ?? []),
);

const code = await outputs[0]?.text();

if (code === undefined || packages.size === 0) {
  throw new Error('The build gave no bundle, or no list of what is in it');
}

const notices = [
  `zed-bun is under this licence:\n\n${readFileSync('LICENSE', 'utf8').trim()}`,
  `The debug adapter is from https://github.com/oven-sh/bun at ${readVendoredTag()}. Bun is MIT-licensed, on the terms above.`,
  ...[...packages].toSorted().map(readNotice),
];

mkdirSync('dist', { recursive: true });

writeFileSync(
  'dist/zed-bun.js',
  `${code.trimEnd()}\n\n/*\n${notices.join('\n\n---\n\n').replaceAll('*/', '* /')}\n*/\n`,
);

function readVendoredTag(): string {
  const tag = /bun-v\d+\.\d+\.\d+/.exec(readFileSync('vendor/bun/VENDOR.md', 'utf8'))?.[0];

  if (tag === undefined) {
    throw new Error('vendor/bun/VENDOR.md names no release of Bun');
  }

  return tag;
}

function readNotice(folder: string): string {
  const name = folder.slice(folder.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const licence = readdirSync(folder).find((file) => LICENCE.test(file));

  if (licence === undefined) {
    throw new Error(`${name} is in the bundle and has no licence file to put beside it`);
  }

  return `${name} is under this licence:\n\n${readFileSync(join(folder, licence), 'utf8').trim()}`;
}
