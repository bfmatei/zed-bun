import { SEVERITY } from './protocol.ts';
import type { Diagnostic } from './protocol.ts';
import { isRecord, SEVERITIES } from './settings.ts';
import type { Severity } from './settings.ts';
import { createLineStarts, positionAt } from './text.ts';

export interface Advisory {
  title: string;
  url: string;
  severity: Severity;
  vulnerableVersions: string | undefined;
}

export interface Exposure {
  name: string;
  advisories: Advisory[];
}

export interface Workspace {
  path: string;
  name: string | undefined;
  dependencies: string[];
}

export interface Lockfile {
  workspaces: Workspace[];
  packages: Map<string, { name: string; version: string; dependencies: string[] }>;
}

export const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

export function buildAuditArgs(): string[] {
  return ['audit', '--json'];
}

export function parseAudit(stdout: string): Map<string, Advisory[]> | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed)) {
    return undefined;
  }

  const advisories = new Map<string, Advisory[]>();

  for (const [name, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) {
      continue;
    }

    const byUrl = new Map<string, Advisory>();

    for (const value of list) {
      if (!isRecord(value) || typeof value['url'] !== 'string') {
        continue;
      }

      const severity = SEVERITIES.find((known) => known === value['severity']) ?? 'low';
      const title = typeof value['title'] === 'string' ? value['title'] : 'Advisory';
      const range = value['vulnerable_versions'];
      const vulnerableVersions = typeof range === 'string' && range !== '' ? range : undefined;
      const known = byUrl.get(value['url']);

      if (known === undefined || rank(severity) > rank(known.severity)) {
        byUrl.set(value['url'], { title, url: value['url'], severity, vulnerableVersions });
      }
    }

    if (byUrl.size > 0) {
      advisories.set(name, [...byUrl.values()]);
    }
  }

  return advisories;
}

export function readLockfile(text: string): Lockfile | undefined {
  let parsed: unknown;

  try {
    parsed = Bun.JSONC.parse(text);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed) || !isRecord(parsed['workspaces']) || !isRecord(parsed['packages'])) {
    return undefined;
  }

  const workspaces = Object.entries(parsed['workspaces']).flatMap(([path, value]) =>
    isRecord(value)
      ? [
          {
            path,
            name: typeof value['name'] === 'string' ? value['name'] : undefined,
            dependencies: readDependencyNames(value),
          },
        ]
      : [],
  );

  const packages = new Map<string, { name: string; version: string; dependencies: string[] }>();

  for (const [key, entry] of Object.entries(parsed['packages'])) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
      continue;
    }

    const at = entry[0].lastIndexOf('@');
    const name = at > 0 ? entry[0].slice(0, at) : entry[0];
    const version = at > 0 ? entry[0].slice(at + 1) : '';
    const metadata: unknown = entry[2];

    packages.set(key, {
      name,
      version,
      dependencies: isRecord(metadata) ? readDependencyNames(metadata) : [],
    });
  }

  return { workspaces, packages };
}

export function findExposures(
  lockfile: Lockfile,
  workspace: Workspace,
  advisories: Map<string, Advisory[]>,
): Map<string, Exposure[]> {
  const exposures = new Map<string, Exposure[]>();

  if (advisories.size === 0) {
    return exposures;
  }

  const root = workspace.name === undefined ? [] : [workspace.name];

  for (const dependency of workspace.dependencies) {
    const reached = new Map<string, Map<string, Advisory>>();
    const seen = new Set<string>();
    const start = resolveKey(lockfile, root, dependency);
    const queue = start === undefined ? [] : [start];

    while (queue.length > 0) {
      const key = queue.shift() ?? '';

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);

      const entry = lockfile.packages.get(key);

      if (entry === undefined) {
        continue;
      }

      const applying = (advisories.get(entry.name) ?? []).filter((advisory) =>
        isAffected(advisory, entry.version),
      );

      if (applying.length > 0) {
        const byUrl = reached.get(entry.name) ?? new Map<string, Advisory>();

        for (const advisory of applying) {
          byUrl.set(advisory.url, advisory);
        }

        reached.set(entry.name, byUrl);
      }

      for (const child of entry.dependencies) {
        const childKey = resolveKey(lockfile, splitKey(key), child);

        if (childKey !== undefined) {
          queue.push(childKey);
        }
      }
    }

    if (reached.size > 0) {
      exposures.set(
        dependency,
        [...reached]
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([name, byUrl]) => ({ name, advisories: [...byUrl.values()] })),
      );
    }
  }

  return exposures;
}

function isAffected(advisory: Advisory, version: string): boolean {
  if (advisory.vulnerableVersions === undefined || !/^\d+\.\d+\.\d+/.test(version)) {
    return true;
  }

  try {
    return Bun.semver.satisfies(version, advisory.vulnerableVersions);
  } catch {
    return true;
  }
}

export function buildAuditDiagnostics(
  text: string,
  exposures: Map<string, Exposure[]>,
  minimum: Severity,
): Diagnostic[] {
  const ranges = findDependencyRanges(text);
  const starts = createLineStarts(text);
  const diagnostics: Diagnostic[] = [];

  for (const [dependency, reached] of exposures) {
    const range = ranges.get(dependency);

    if (range === undefined) {
      continue;
    }

    const found = reached.flatMap(({ name, advisories }) => {
      const list = advisories.filter((advisory) => rank(advisory.severity) >= rank(minimum));

      return list.length === 0 ? [] : [{ name, list }];
    });

    const worst = found
      .flatMap((entry) => entry.list)
      .reduce<Advisory | undefined>(
        (top, advisory) =>
          top === undefined || rank(advisory.severity) > rank(top.severity) ? advisory : top,
        undefined,
      );

    if (worst === undefined) {
      continue;
    }

    const lines = found.map((entry) => {
      const subject =
        entry.name === dependency ? entry.name : `${entry.name}, through ${dependency}`;

      const titles = entry.list
        .map((advisory) => `${advisory.title} (${advisory.severity})`)
        .join('; ');

      return `${subject}: ${titles}`;
    });

    diagnostics.push({
      range: { start: positionAt(starts, range.start), end: positionAt(starts, range.end) },
      severity: SEVERITY_OF[worst.severity],
      source: 'bun audit',
      message: [...lines, 'bun audit fix upgrades what the version ranges allow.'].join('\n'),
      code: worst.url.split('/').at(-1) ?? 'advisory',
      codeDescription: { href: worst.url },
    });
  }

  return diagnostics;
}

export function findDependencyRanges(text: string): Map<string, { start: number; end: number }> {
  const ranges = new Map<string, { start: number; end: number }>();

  for (const field of DEPENDENCY_FIELDS) {
    const open = new RegExp(`"${field}"\\s*:\\s*\\{`).exec(text);

    if (open === null) {
      continue;
    }

    const start = open.index + open[0].length;
    const close = text.indexOf('}', start);
    const body = text.slice(start, close === -1 ? text.length : close);

    for (const match of body.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)) {
      const name = match[1] ?? '';

      if (ranges.has(name)) {
        continue;
      }

      const keyStart = start + match.index;

      ranges.set(name, { start: keyStart, end: keyStart + name.length + 2 });
    }
  }

  return ranges;
}

export function rank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

const SEVERITY_OF: Record<Severity, number> = {
  low: SEVERITY.information,
  moderate: SEVERITY.warning,
  high: SEVERITY.error,
  critical: SEVERITY.error,
};

function readDependencyNames(value: Record<string, unknown>): string[] {
  return DEPENDENCY_FIELDS.flatMap((field) => {
    const dependencies = value[field];

    return isRecord(dependencies) ? Object.keys(dependencies) : [];
  });
}

function splitKey(key: string): string[] {
  const parts: string[] = [];

  for (const part of key.split('/')) {
    const last = parts.at(-1);

    if (last?.startsWith('@') === true && !last.includes('/')) {
      parts[parts.length - 1] = `${last}/${part}`;
    } else {
      parts.push(part);
    }
  }

  return parts;
}

export function findInstalledVersion(
  lockfile: Lockfile,
  workspace: Workspace,
  name: string,
): string | undefined {
  const key = resolveKey(lockfile, workspace.name === undefined ? [] : [workspace.name], name);

  return key === undefined ? undefined : lockfile.packages.get(key)?.version;
}

function resolveKey(lockfile: Lockfile, parent: string[], name: string): string | undefined {
  for (let depth = parent.length; depth >= 0; depth--) {
    const key = [...parent.slice(0, depth), name].join('/');

    if (lockfile.packages.has(key)) {
      return key;
    }
  }

  return undefined;
}
