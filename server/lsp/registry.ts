import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { readText, readToml } from './files.ts';
import { isRecord } from './settings.ts';

export type Environment = Record<string, string | undefined>;

export interface RegistrySources {
  npmrcs: string[];
  bunfigs: unknown[];
  env: Environment;
}

export interface Registry {
  url: string | undefined;
  privateScopes: Set<string>;
}

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

const REGISTRY_VARIABLES = ['BUN_CONFIG_REGISTRY', 'NPM_CONFIG_REGISTRY', 'npm_config_registry'];
const USER_CONFIG_VARIABLES = ['NPM_CONFIG_USERCONFIG', 'npm_config_userconfig'];
const OPTION = /^\s*([^\s=;#[][^=]*?)\s*=\s*(.*?)\s*$/;
const QUOTED = /^(["'])(.*)\1$/;
const COMMENT = /(?<!\\)[;#].*$/;
const NPMRC_VARIABLE = /\$\{([^}?]+)(\??)\}/g;
const BUNFIG_VARIABLE = /^\$(\w+)$/;
const SCOPE_OPTION = /^(@[^:]+):registry$/;
const CREDENTIALS = /\/:\w+=.*$/;

export function readRegistrySources(
  root: string,
  env: Environment = process.env,
  home: string = homedir(),
): RegistrySources {
  const config = env['XDG_CONFIG_HOME'] ?? '';
  const named = firstSet(env, USER_CONFIG_VARIABLES);
  const shared = config === '' ? undefined : resolve(root, config, '.npmrc');

  const userNpmrc =
    named === undefined
      ? shared !== undefined && existsSync(shared)
        ? shared
        : join(home, '.npmrc')
      : resolve(
          root,
          named.replace(/^~(?=\/|$)/, () => home),
        );

  return {
    npmrcs: [userNpmrc, join(root, '.npmrc')].map(readText),
    bunfigs: [
      join(isAbsolute(config) ? config : home, '.bunfig.toml'),
      join(root, 'bunfig.toml'),
    ].map(readToml),
    env,
  };
}

export function readRegistry({ npmrcs, bunfigs, env }: RegistrySources): Registry {
  const privateScopes = new Set<string>();
  let url = DEFAULT_REGISTRY;

  for (const text of npmrcs) {
    const options = readNpmrc(text, env);

    url = options.has('registry') ? (options.get('registry') ?? '') || DEFAULT_REGISTRY : url;

    for (const [option, value] of options) {
      const scope = SCOPE_OPTION.exec(option)?.[1];

      if (scope !== undefined && value !== '') {
        privateScopes.add(scope);
      }
    }
  }

  for (const bunfig of bunfigs) {
    const install = isRecord(bunfig) && isRecord(bunfig['install']) ? bunfig['install'] : {};
    const configured = readUrl(install['registry'], env);

    url = configured === undefined ? url : configured || DEFAULT_REGISTRY;

    for (const [scope, value] of Object.entries(
      isRecord(install['scopes']) ? install['scopes'] : {},
    )) {
      if (value !== '') {
        privateScopes.add(scope.startsWith('@') ? scope : `@${scope}`);
      }
    }
  }

  return { url: cleanUrl(firstSet(env, REGISTRY_VARIABLES) ?? url), privateScopes };
}

export function isServedBy(registry: Registry, tarball: string | undefined): boolean {
  if (registry.url === undefined || tarball === undefined) {
    return false;
  }

  return (
    tarball === '' ||
    (URL.canParse(tarball) && new URL(tarball).origin === new URL(registry.url).origin)
  );
}

function firstSet(env: Environment, names: string[]): string | undefined {
  return names.map((name) => env[name]).find((value) => value !== undefined && value !== '');
}

function readNpmrc(text: string, env: Environment): Map<string, string> {
  const options = new Map<string, string>();

  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('[')) {
      break;
    }

    const [, name, value] = OPTION.exec(line) ?? [];

    if (name === undefined || value === undefined) {
      continue;
    }

    const written =
      QUOTED.exec(value)?.[2] ??
      value
        .replace(COMMENT, '')
        .trimEnd()
        .replaceAll(/\\([;#])/g, '$1');

    options.set(
      name,
      written.replaceAll(
        NPMRC_VARIABLE,
        (reference, variable: string, optional: string) =>
          env[variable] ?? (optional === '' ? reference : ''),
      ),
    );
  }

  return options;
}

function readUrl(value: unknown, env: Environment): string | undefined {
  if (isRecord(value)) {
    return readUrl(value['url'] ?? '', env);
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const variable = BUNFIG_VARIABLE.exec(value)?.[1];

  return variable === undefined ? value : (env[variable] ?? value);
}

function cleanUrl(value: string): string | undefined {
  const bare = value.replace(CREDENTIALS, '');

  if (!URL.canParse(bare)) {
    return undefined;
  }

  const { protocol, origin, pathname } = new URL(bare);

  return protocol === 'https:' || protocol === 'http:'
    ? `${origin}${pathname}`.replace(/\/+$/, '')
    : undefined;
}
