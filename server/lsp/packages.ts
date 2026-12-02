import { DEPENDENCY_FIELDS, findInstalledVersion } from './audit.ts';
import type { Lockfile, Workspace } from './audit.ts';
import { SEVERITY } from './protocol.ts';
import type { CodeAction, Diagnostic, Range, TextEdit } from './protocol.ts';
import { isRecord } from './settings.ts';
import { createLineStarts, positionAt, rangesOverlap } from './text.ts';

export interface Declared {
  name: string;
  range: string;
  keyStart: number;
  keyEnd: number;
  valueStart: number;
  valueEnd: number;
}

export interface Facts {
  tags: Record<string, string>;
  deprecated: string | undefined;
}

export interface Registry {
  url: string;
  privateScopes: Set<string>;
}

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

const NOT_REGISTRY =
  /^(?:workspace:|file:|link:|portal:|catalog:|npm:|git|github:|https?:|\.|\/|~\/)|\/[^/]*#?/;

const SIMPLE_RANGE = /^([~^=]?)v?\d+(?:\.\d+){0,2}(?:-[\w.-]+)?$/;
const REGISTRY_VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/;

export function findDeclaredDependencies(text: string): Declared[] {
  const declared: Declared[] = [];
  const seen = new Set<string>();

  for (const field of DEPENDENCY_FIELDS) {
    const open = new RegExp(`"${field}"\\s*:\\s*\\{`).exec(text);

    if (open === null) {
      continue;
    }

    const start = open.index + open[0].length;
    const close = text.indexOf('}', start);
    const body = text.slice(start, close === -1 ? text.length : close);

    for (const match of body.matchAll(/"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      const [whole, name = '', range = ''] = match;

      if (seen.has(name)) {
        continue;
      }

      seen.add(name);

      const keyStart = start + match.index;
      const valueEnd = keyStart + whole.length - 1;

      declared.push({
        name,
        range,
        keyStart,
        keyEnd: keyStart + name.length + 2,
        valueStart: valueEnd - range.length,
        valueEnd,
      });
    }
  }

  return declared;
}

export function isFromRegistry(dependency: Declared, registry: Registry): boolean {
  if (dependency.range === '' || NOT_REGISTRY.test(dependency.range)) {
    return false;
  }

  const scope = dependency.name.startsWith('@') ? dependency.name.split('/')[0] : undefined;

  return scope === undefined || !registry.privateScopes.has(scope);
}

export function buildUpdatedRange(range: string, version: string): string | undefined {
  const match = SIMPLE_RANGE.exec(range.trim());

  return match === null ? undefined : `${match[1] ?? ''}${version}`;
}

export function readRegistry(bunfig: unknown, npmrc: string): Registry {
  const install = isRecord(bunfig) && isRecord(bunfig['install']) ? bunfig['install'] : {};
  const configured = install['registry'];

  const url =
    typeof configured === 'string'
      ? configured
      : isRecord(configured) && typeof configured['url'] === 'string'
        ? configured['url']
        : (/^\s*registry\s*=\s*(\S+)/m.exec(npmrc)?.[1] ?? DEFAULT_REGISTRY);

  const scopes = isRecord(install['scopes']) ? Object.keys(install['scopes']) : [];

  const npmrcScopes = [...npmrc.matchAll(/^\s*(@[\w.-]+):registry\s*=/gm)].map(
    (match) => match[1] ?? '',
  );

  return {
    url: url.replace(/\/+$/, ''),
    privateScopes: new Set(
      [...scopes, ...npmrcScopes].map((scope) => (scope.startsWith('@') ? scope : `@${scope}`)),
    ),
  };
}

export function buildDistTagsUrl(registry: Registry, name: string): string {
  return `${registry.url}/-/package/${encodeURIComponent(name).replace(/^%40/, '@')}/dist-tags`;
}

export function buildManifestUrl(registry: Registry, name: string, version: string): string {
  return `${registry.url}/${encodeURIComponent(name).replace(/^%40/, '@')}/${encodeURIComponent(version)}`;
}

export function findNewer(
  installed: string,
  tags: Record<string, string>,
): { version: string; tag: string } | undefined {
  const latest = tags['latest'];
  const channel = /-([a-z]+)/i.exec(installed)?.[1];

  if (channel !== undefined) {
    const tagged = tags[channel];

    if (tagged !== undefined && isNewer(tagged, installed)) {
      return { version: tagged, tag: channel };
    }

    const ahead =
      latest !== undefined &&
      (latest.includes('-')
        ? isNewer(latest, installed)
        : isNewer(latest, installed.split('-')[0] ?? installed));

    return ahead ? { version: latest, tag: 'latest' } : undefined;
  }

  return latest !== undefined && isNewer(latest, installed)
    ? { version: latest, tag: 'latest' }
    : undefined;
}

export function isNewer(candidate: string, installed: string): boolean {
  try {
    return Bun.semver.order(candidate, installed) === 1;
  } catch {
    return false;
  }
}

export function buildPackageDiagnostics(
  text: string,
  declared: Declared[],
  installed: Map<string, string | undefined>,
  readFacts: (name: string, version: string) => Facts | undefined,
  showOutdated: boolean,
): Diagnostic[] {
  const starts = createLineStarts(text);

  const at = (start: number, end: number): Range => ({
    start: positionAt(starts, start),
    end: positionAt(starts, end),
  });

  const diagnostics: Diagnostic[] = [];

  for (const dependency of declared) {
    if (!installed.has(dependency.name)) {
      continue;
    }

    const version = installed.get(dependency.name);

    if (version === undefined) {
      diagnostics.push({
        range: at(dependency.keyStart, dependency.keyEnd),
        severity: SEVERITY.warning,
        source: 'bun install',
        message: `${dependency.name} is not in bun.lock: run bun install.`,
      });

      continue;
    }

    if (!satisfies(version, dependency.range)) {
      diagnostics.push({
        range: at(dependency.valueStart, dependency.valueEnd),
        severity: SEVERITY.warning,
        source: 'bun install',
        message: `bun.lock has ${version}, which ${dependency.range} does not allow: run bun install.`,
      });
    }

    const fact = readFacts(dependency.name, version);

    if (fact?.deprecated !== undefined) {
      diagnostics.push({
        range: at(dependency.keyStart, dependency.keyEnd),
        severity: SEVERITY.warning,
        source: 'npm',
        code: 'deprecated',
        message: `${dependency.name} ${version} is deprecated: ${fact.deprecated}`,
        tags: [2],
      });
    }

    const newer = showOutdated && fact !== undefined ? findNewer(version, fact.tags) : undefined;

    if (newer !== undefined) {
      const which = newer.tag === 'latest' ? 'latest version' : `latest ${newer.tag} version`;

      diagnostics.push({
        range: at(dependency.valueStart, dependency.valueEnd),
        severity: SEVERITY.information,
        source: 'npm',
        code: 'outdated',
        message: `${newer.version} is the ${which}; ${version} is installed.`,
      });
    }
  }

  return diagnostics;
}

export function buildUpdateActions(
  uri: string,
  text: string,
  declared: Declared[],
  latest: Map<string, string>,
  range: Range,
): CodeAction[] {
  const starts = createLineStarts(text);
  const updates: { name: string; edit: TextEdit; here: boolean }[] = [];

  for (const dependency of declared) {
    const version = latest.get(dependency.name);

    const updated =
      version === undefined ? undefined : buildUpdatedRange(dependency.range, version);

    if (updated === undefined || updated === dependency.range) {
      continue;
    }

    const editRange = {
      start: positionAt(starts, dependency.valueStart),
      end: positionAt(starts, dependency.valueEnd),
    };

    const lineRange = { start: positionAt(starts, dependency.keyStart), end: editRange.end };

    updates.push({
      name: `${dependency.name} to ${updated}`,
      edit: { range: editRange, newText: updated },
      here: rangesOverlap(lineRange, range),
    });
  }

  const here = updates.filter((update) => update.here);

  if (here.length === 0) {
    return [];
  }

  const actions: CodeAction[] = here.map((update) => ({
    title: `Update ${update.name}`,
    kind: 'quickfix',
    isPreferred: true,
    edit: { changes: { [uri]: [update.edit] } },
  }));

  if (updates.length > 1) {
    actions.push({
      title: `Update all ${updates.length} outdated dependencies in this file`,
      kind: 'quickfix',
      edit: { changes: { [uri]: updates.map((update) => update.edit) } },
    });
  }

  return actions;
}

export function readInstalled(
  lockfile: Lockfile,
  workspace: Workspace,
  declared: Declared[],
  registry: Registry,
): Map<string, string | undefined> {
  const workspaces = new Set(lockfile.workspaces.map((candidate) => candidate.name));
  const installed = new Map<string, string | undefined>();

  for (const dependency of declared) {
    if (!isFromRegistry(dependency, registry) || workspaces.has(dependency.name)) {
      continue;
    }

    const version = findInstalledVersion(lockfile, workspace, dependency.name);

    if (version !== undefined && !REGISTRY_VERSION.test(version)) {
      continue;
    }

    installed.set(dependency.name, version);
  }

  return installed;
}

function satisfies(version: string, range: string): boolean {
  if (!/\d/.test(range)) {
    return true;
  }

  try {
    return Bun.semver.satisfies(version, range);
  } catch {
    return true;
  }
}
