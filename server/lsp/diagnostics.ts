import type { Diagnostic } from './protocol.ts';

export type Kind =
  'lint' | 'typecheck' | 'aot' | 'test' | 'bunfig' | 'audit' | 'packages' | 'failure';

export interface DiagnosticStore {
  set: (path: string, kind: Kind, diagnostics: Diagnostic[]) => void;
  read: (path: string, kind: Kind) => Diagnostic[];
  paths: (kind: Kind) => string[];
  clear: (kind: Kind) => void;
}

export function createDiagnosticStore(
  publish: (path: string, diagnostics: Diagnostic[]) => void,
): DiagnosticStore {
  const files = new Map<string, Map<Kind, Diagnostic[]>>();
  const published = new Map<string, string>();

  function set(path: string, kind: Kind, diagnostics: Diagnostic[]): void {
    const kinds = files.get(path) ?? new Map<Kind, Diagnostic[]>();

    if (diagnostics.length === 0) {
      kinds.delete(kind);
    } else {
      kinds.set(kind, diagnostics);
    }

    if (kinds.size === 0) {
      files.delete(path);
    } else {
      files.set(path, kinds);
    }

    const all = [...kinds.values()].flat();
    const key = JSON.stringify(all);

    if ((published.get(path) ?? '[]') === key) {
      return;
    }

    if (all.length === 0) {
      published.delete(path);
    } else {
      published.set(path, key);
    }

    publish(path, all);
  }

  return {
    set,
    read: (path, kind) => files.get(path)?.get(kind) ?? [],
    paths: (kind) => [...files].filter(([, kinds]) => kinds.has(kind)).map(([path]) => path),
    clear: (kind) => {
      for (const [path, kinds] of files) {
        if (kinds.has(kind)) {
          set(path, kind, []);
        }
      }
    },
  };
}
