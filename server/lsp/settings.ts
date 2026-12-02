export type Toggle = 'auto' | boolean;

export const SEVERITIES = ['low', 'moderate', 'high', 'critical'] as const;

export type Severity = (typeof SEVERITIES)[number];

export interface Settings {
  lint: {
    enabled: Toggle;
    run: 'onType' | 'onSave';
    debounce: number;
    disableRuleActions: boolean;
    project: boolean;
  };
  typecheck: {
    enabled: Toggle;
    build: Toggle;
    project: string | undefined;
    openFiles: boolean;
    debounce: number;
    aot: string[];
  };
  test: { enabled: Toggle; runOnSave: boolean; openReport: 'never' | 'onFailure' | 'always' };
  bunfig: { enabled: Toggle };
  audit: { enabled: Toggle; level: Severity };
  format: { enabled: Toggle };
  coverage: { enabled: Toggle };
  shell: { enabled: Toggle };
  packages: { enabled: Toggle; outdated: boolean };
}

export const DEFAULT_SETTINGS: Settings = {
  lint: { enabled: 'auto', run: 'onType', debounce: 250, disableRuleActions: true, project: true },
  typecheck: {
    enabled: 'auto',
    build: 'auto',
    project: undefined,
    openFiles: false,
    debounce: 300,
    aot: [],
  },
  test: { enabled: 'auto', runOnSave: false, openReport: 'never' },
  bunfig: { enabled: 'auto' },
  audit: { enabled: 'auto', level: 'low' },
  format: { enabled: 'auto' },
  coverage: { enabled: 'auto' },
  shell: { enabled: 'auto' },
  packages: { enabled: 'auto', outdated: true },
};

export function readSettings(value: unknown): Settings {
  const root = isRecord(value) && isRecord(value['bun']) ? value['bun'] : value;
  const lint = section(root, 'lint');
  const typecheck = section(root, 'typecheck');
  const test = section(root, 'test');
  const bunfig = section(root, 'bunfig');
  const audit = section(root, 'audit');
  const format = section(root, 'format');
  const coverage = section(root, 'coverage');
  const shell = section(root, 'shell');
  const packages = section(root, 'packages');
  const defaults = DEFAULT_SETTINGS;

  return {
    lint: {
      enabled: toggle(lint['enabled'], defaults.lint.enabled),
      run: lint['run'] === 'onSave' || lint['run'] === 'onType' ? lint['run'] : defaults.lint.run,
      debounce: count(lint['debounce'], defaults.lint.debounce),
      disableRuleActions: flag(lint['disableRuleActions'], defaults.lint.disableRuleActions),
      project: flag(lint['project'], defaults.lint.project),
    },
    typecheck: {
      enabled: toggle(typecheck['enabled'], defaults.typecheck.enabled),
      build: toggle(typecheck['build'], defaults.typecheck.build),
      project:
        typeof typecheck['project'] === 'string' && typecheck['project'] !== ''
          ? typecheck['project']
          : defaults.typecheck.project,
      openFiles: flag(typecheck['openFiles'], defaults.typecheck.openFiles),
      debounce: count(typecheck['debounce'], defaults.typecheck.debounce),
      aot: Array.isArray(typecheck['aot'])
        ? typecheck['aot'].filter(
            (entry): entry is string => typeof entry === 'string' && entry !== '',
          )
        : defaults.typecheck.aot,
    },
    test: {
      enabled: toggle(test['enabled'], defaults.test.enabled),
      runOnSave: flag(test['runOnSave'], defaults.test.runOnSave),
      openReport:
        test['openReport'] === 'onFailure' ||
        test['openReport'] === 'always' ||
        test['openReport'] === 'never'
          ? test['openReport']
          : defaults.test.openReport,
    },
    bunfig: { enabled: toggle(bunfig['enabled'], defaults.bunfig.enabled) },
    audit: {
      enabled: toggle(audit['enabled'], defaults.audit.enabled),
      level: SEVERITIES.find((severity) => severity === audit['level']) ?? defaults.audit.level,
    },
    format: { enabled: toggle(format['enabled'], defaults.format.enabled) },
    coverage: { enabled: toggle(coverage['enabled'], defaults.coverage.enabled) },
    shell: { enabled: toggle(shell['enabled'], defaults.shell.enabled) },
    packages: {
      enabled: toggle(packages['enabled'], defaults.packages.enabled),
      outdated: flag(packages['outdated'], defaults.packages.outdated),
    },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function section(root: unknown, name: string): Record<string, unknown> {
  const value = isRecord(root) ? root[name] : undefined;

  return isRecord(value) ? value : {};
}

function toggle(value: unknown, fallback: Toggle): Toggle {
  return value === 'auto' || typeof value === 'boolean' ? value : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function count(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}
