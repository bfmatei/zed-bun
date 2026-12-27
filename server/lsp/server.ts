import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildAuditArgs,
  buildAuditDiagnostics,
  findExposures,
  parseAudit,
  readLockfile,
} from './audit.ts';
import {
  buildBunfigDiagnostics,
  buildCompletions,
  buildRulesArgs,
  findCompletionContext,
  findRuleAt,
  formatRuleDocs,
  parseRules,
} from './bunfig.ts';
import type { Rule } from './bunfig.ts';
import { buildCoverageArgs, formatCoverageSummary, parseLcov } from './coverage.ts';
import { createDiagnosticStore } from './diagnostics.ts';
import { parseToolFailure } from './failure.ts';
import type { ToolFailure } from './failure.ts';
import { openPrivateFolder, readText } from './files.ts';
import { buildFormatArgs, buildFormatEdits } from './format.ts';
import {
  buildFixAllAction,
  buildFixEverythingAction,
  buildLintActions,
  buildLintArgs,
  buildLintDiagnostics,
  buildProjectLintArgs,
  parseLintOutput,
  parseProjectLintOutput,
} from './lint.ts';
import type { LintMessage } from './lint.ts';
import {
  buildDistTagsUrl,
  buildManifestUrl,
  buildPackageDiagnostics,
  buildUpdateActions,
  findDeclaredDependencies,
  findNewer,
  readInstalled,
} from './packages.ts';
import type { Facts } from './packages.ts';
import { findTestFolder, isOn, readCoverageDir, readProject } from './project.ts';
import type { Project } from './project.ts';
import { isPosition, isRange, MESSAGE_TYPE, SEVERITY } from './protocol.ts';
import type { CodeAction, Diagnostic, Range } from './protocol.ts';
import { DEFAULT_REGISTRY, readRegistry, readRegistrySources } from './registry.ts';
import type { Registry } from './registry.ts';
import { formatRunFailure, formatTestReport } from './report.ts';
import { createConnection, logError } from './rpc.ts';
import type { Connection } from './rpc.ts';
import { createRunner, NOT_STARTED } from './run.ts';
import type { Running } from './run.ts';
import { DEFAULT_SETTINGS, isRecord, readSettings } from './settings.ts';
import type { Settings } from './settings.ts';
import { encodeTokens, findShellTokens, TOKEN_TYPES } from './shell.ts';
import { buildTestArgs, findTestScope, formatSelection, parseJunit, TEST_FILE } from './tests.ts';
import type { Selection, TestFailure } from './tests.ts';
import { createLineStarts, offsetAt, positionAt, wordEnd } from './text.ts';
import {
  buildAotArgs,
  buildCheckArgs,
  isAotProblem,
  isInDependencies,
  parseCheckOutput,
} from './typecheck.ts';
import type { TypeProblem } from './typecheck.ts';

interface Document {
  uri: string;
  path: string;
  text: string;
  version: number;
}

interface LintCache {
  version: number;
  messages: LintMessage[];
  fixable: boolean;
  output?: Promise<string | undefined>;
}

type Features = Record<
  'lint' | 'typecheck' | 'test' | 'coverage' | 'bunfig' | 'audit' | 'format' | 'shell' | 'packages',
  boolean
>;

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const PROJECT_FILE = /^(bunfig\.toml|package\.json|bun\.lockb?|tsconfig(\..+)?\.json)$/;
const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);
const RUN_TESTS = 'bun.runTests';
const OPEN_REPORT = 'bun.openTestReport';
const RUN_COVERAGE = 'bun.runCoverage';
const FIX_ALL = 'source.fixAll.bun';
const FORMAT_METHODS = ['textDocument/formatting', 'textDocument/rangeFormatting'];
const RELOAD_DELAY = 200;
const AUDIT_INTERVAL = 10 * 60 * 1000;
const PROJECT_LINT_DELAY = 1000;
const LEAVE_DELAY = 2000;
const CLOSED_BY_VIEW = 1000;
const LINT_CONCURRENCY = 4;
const OUTPUT_LIMIT = 1024 * 1024;
const REPORT_AGE = 7 * 24 * 60 * 60 * 1000;

const WATCHED_FILES = [
  '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
  '**/bunfig.toml',
  '**/package.json',
  '**/bun.lock',
  '**/bun.lockb',
  '**/tsconfig*.json',
];

export function runLanguageServer(): void {
  const connection = createConnection(process.stdin, (text) => process.stdout.write(text));
  const server = createLanguageServer(connection);

  const quit = (): void => {
    server.close();
    process.exit(0);
  };

  connection.listen(quit);
  process.on('SIGTERM', quit);
  process.on('unhandledRejection', logError);
}

export function createLanguageServer(
  connection: Connection,
  leaveDelay = LEAVE_DELAY,
): { close: () => void } {
  const documents = new Map<string, Document>();
  const lintCaches = new Map<string, LintCache>();
  const lintTimers = new Map<string, Timer>();
  const lintRuns = new Map<string, Running>();
  const lintWaiting = new Set<string>();
  let lintsActive = 0;
  const runner = createRunner();
  const testRuns = new Map<string, Running>();
  const testFailures = new Map<string, TestFailure[]>();
  const reports = new Map<string, string>();
  const projectLint = new Map<string, Diagnostic[]>();
  const typeDiagnostics = new Map<string, Diagnostic[]>();
  const leftToEditor = new Map<string, number>();
  const leaveTimers = new Map<string, Timer>();
  const keptShown = new Set<string>();
  const shownFailures = new Map<string, ToolFailure>();

  const store = createDiagnosticStore((path, diagnostics) => {
    connection.notify('textDocument/publishDiagnostics', { uri: uriOf(path), diagnostics });
  });

  let root = process.cwd();
  let settings: Settings = DEFAULT_SETTINGS;
  let settingsKey = JSON.stringify(settings);
  let closing = false;
  let project: Project = readProject(root);

  let features: Features = {
    lint: false,
    typecheck: false,
    test: false,
    coverage: false,
    bunfig: false,
    audit: false,
    format: false,
    shell: false,
    packages: false,
  };

  let progressSupported = false;
  let tokenRefreshSupported = false;
  let showDocumentSupported = false;
  let versionedEditsSupported = false;
  let formatRegistrationSupported = false;
  let formatRegistered = false;
  let watchRegistrationSupported = false;
  let watchedByClient = false;
  const tools = { lint: false, fmt: false, check: false, noScript: false, aot: false };
  let toolFolder: string | undefined;
  let warned = '';
  let initialized = false;
  let probed = false;
  let probeFailed = false;
  let ready: Promise<void> | undefined;

  const onReadyRequest = (method: string, handler: (params: unknown) => unknown): void => {
    connection.onRequest(method, async (params) => {
      await ready;

      return handler(params);
    });
  };

  let coverageRun: Running | undefined;
  let progressCount = 0;
  let reportCount = 0;
  let watcher: FSWatcher | undefined;
  let typecheckTimer: Timer | undefined;
  let typecheckRun: Running | undefined;
  let aotRun: Running | undefined;
  let reloadTimer: Timer | undefined;
  let rules: Promise<Map<string, Rule>> | undefined;
  let projectLintTimer: Timer | undefined;
  let projectLintRun: Running | undefined;
  let auditTimer: Timer | undefined;
  let auditRun: Running | undefined;
  let lastAudit = 0;
  let packagesTimer: Timer | undefined;
  let packagesCheck = 0;
  let registry: Registry = { url: DEFAULT_REGISTRY, privateScopes: new Set() };
  const facts = new Map<string, Facts>();
  const factsFetched = new Map<string, number>();
  const factsFetching = new Map<string, Promise<void>>();

  function uriOf(path: string): string {
    return documents.get(path)?.uri ?? pathToFileURL(path).href;
  }

  function log(message: string): void {
    connection.notify('window/logMessage', { type: MESSAGE_TYPE.log, message });
  }

  function readFeatures(): Features {
    return {
      lint: isOn(settings.lint.enabled, project.bun && project.lintConfig),
      typecheck: isOn(settings.typecheck.enabled, project.bun && project.tsconfig),
      test: isOn(settings.test.enabled, project.bun),
      bunfig: isOn(settings.bunfig.enabled, project.bun),
      audit: isOn(settings.audit.enabled, project.bun && project.lockfile),
      format: isOn(settings.format.enabled, project.bun && project.fmtConfig),
      coverage: isOn(settings.coverage.enabled, project.bun),
      shell: isOn(settings.shell.enabled, project.bun),
      packages: isOn(settings.packages.enabled, project.bun && project.lockfile),
    };
  }

  function isolatedFolder(): string {
    if (toolFolder === undefined || !existsSync(join(toolFolder, 'package.json'))) {
      toolFolder = mkdtempSync(join(tmpdir(), 'zed-bun-tools-'));
      writeFileSync(join(toolFolder, 'package.json'), '{}\n');
    }

    return toolFolder;
  }

  async function probeTools(): Promise<void> {
    const cwd = isolatedFolder();

    async function usage(name: string): Promise<string> {
      const help = await runner.run([name, '--no-script', '--help'], { cwd }).outcome;

      if (help?.exitCode === NOT_STARTED) {
        throw new Error(help.stderr.trim());
      }

      return help?.exitCode === 0 && help.stdout.includes(`Usage: bun ${name}`) ? help.stdout : '';
    }

    const [lint, fmt, check] = await Promise.all([usage('lint'), usage('fmt'), usage('check')]);

    tools.lint = lint !== '';
    tools.fmt = fmt !== '';
    tools.check = check !== '';
    tools.noScript = check.includes('--no-script');
    tools.aot = check.includes('--aot');
  }

  function warnMissingTools(wanted: Features): void {
    const missing: string[] = [];

    if (!tools.lint && (wanted.lint || settings.bunfig.enabled === true)) {
      missing.push('bun lint');
    }

    if (wanted.format && !tools.fmt) {
      missing.push('bun fmt');
    }

    if (wanted.typecheck && !tools.check) {
      missing.push('bun check');
    } else if (wanted.typecheck && !tools.aot && settings.typecheck.aot.length > 0) {
      missing.push('bun check --aot');
    }

    const names = missing.join(', ');

    if (names !== '' && names !== warned) {
      showMessage(
        MESSAGE_TYPE.warning,
        `Bun ${Bun.version} lacks ${names}. Use Bun 1.5.0 or later to enable all features.`,
      );
    }

    warned = names;
  }

  function applyFeatures(): void {
    if (!initialized || closing) {
      return;
    }

    const next = readFeatures();

    if (!probed && (next.lint || next.bunfig || next.format || next.typecheck)) {
      ready ??= probeTools()
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);

          probeFailed = true;
          showMessage(MESSAGE_TYPE.error, `Bun's tools could not be started: ${reason}`);
        })
        .then(() => {
          probed = true;
          applyFeatures();
        });

      return;
    }

    if (!probeFailed) {
      warnMissingTools(next);
    }

    next.lint &&= tools.lint;
    next.bunfig &&= tools.lint;
    next.typecheck &&= tools.check;
    next.format &&= tools.fmt;

    if (!next.lint) {
      for (const run of lintRuns.values()) {
        run.stop();
      }

      for (const timer of lintTimers.values()) {
        clearTimeout(timer);
      }

      lintRuns.clear();
      lintTimers.clear();
      lintWaiting.clear();
      lintCaches.clear();
      store.clear('lint');
      clearFailure('bun lint');
    }

    if (!next.lint || !settings.lint.project) {
      clearTimeout(projectLintTimer);
      projectLintRun?.stop();
      projectLintRun = undefined;

      for (const path of projectLint.keys()) {
        if (!documents.has(path)) {
          store.set(path, 'lint', []);
        }
      }

      projectLint.clear();
    }

    if (!next.typecheck) {
      clearTimeout(typecheckTimer);
      typecheckRun?.stop();
      typecheckRun = undefined;
      aotRun?.stop();
      aotRun = undefined;
      typeDiagnostics.clear();
      store.clear('typecheck');
      store.clear('aot');
      clearFailure('bun check');
    }

    if (!next.test) {
      for (const run of testRuns.values()) {
        run.stop();
      }

      testRuns.clear();
      store.clear('test');
    }

    if (!next.bunfig) {
      store.clear('bunfig');
    }

    if (!next.coverage) {
      coverageRun?.stop();
      coverageRun = undefined;
    }

    if (!next.packages) {
      clearTimeout(packagesTimer);
      store.clear('packages');
    }

    if (next.shell !== features.shell && tokenRefreshSupported) {
      connection.request('workspace/semanticTokens/refresh').catch(logError);
    }

    if (!next.audit) {
      clearTimeout(auditTimer);
      auditRun?.stop();
      auditRun = undefined;
      lastAudit = 0;
      store.clear('audit');
    }

    features = next;

    const parts = Object.entries(features).map(([name, on]) => `${name} ${onOff(on)}`);

    log(`bun in ${root}: ${parts.join(', ')}`);
    updateWatcher();
    updateFormatter();

    if (features.lint) {
      for (const path of documents.keys()) {
        scheduleLint(path, 0);
      }

      if (settings.lint.project) {
        scheduleProjectLint(0);
      } else {
        void validateLintConfig();
      }
    }

    if (features.typecheck) {
      scheduleTypecheck(0);
    }

    if (features.bunfig) {
      for (const path of documents.keys()) {
        void updateBunfig(path);
      }
    }

    if (features.audit && Date.now() - lastAudit > AUDIT_INTERVAL) {
      scheduleAudit(RELOAD_DELAY);
    }

    if (features.packages) {
      schedulePackages(RELOAD_DELAY);
    }
  }

  function updateWatcher(): void {
    if (!project.bun) {
      watcher?.close();
      watcher = undefined;

      return;
    }

    if (watchedByClient || watcher !== undefined) {
      return;
    }

    if (watchRegistrationSupported) {
      void registerWatcher();
    } else {
      startWatcher();
    }
  }

  function updateFormatter(): void {
    if (!formatRegistrationSupported || formatRegistered === features.format) {
      return;
    }

    const registrations = FORMAT_METHODS.map((method) => ({ id: `zed-bun-${method}`, method }));

    const request = features.format
      ? connection.request('client/registerCapability', { registrations })
      : connection.request('client/unregisterCapability', { unregisterations: registrations });

    formatRegistered = features.format;
    request.catch(logError);
  }

  async function registerWatcher(): Promise<void> {
    watchedByClient = true;

    const baseUri = pathToFileURL(root).href;

    try {
      await connection.request('client/registerCapability', {
        registrations: [
          {
            id: 'zed-bun-files',
            method: 'workspace/didChangeWatchedFiles',
            registerOptions: {
              watchers: WATCHED_FILES.map((pattern) => ({ globPattern: { baseUri, pattern } })),
            },
          },
        ],
      });

      log('bun: the editor watches the files');
    } catch (error) {
      logError(error);
      watchedByClient = false;
      watchRegistrationSupported = false;

      if (!closing) {
        startWatcher();
      }
    }
  }

  function startWatcher(): void {
    try {
      watcher = watch(root, { recursive: true }, (_event, name) => {
        if (typeof name === 'string') {
          onFileChange(name);
        }
      });

      watcher.on('error', logError);
      log('bun: Bun watches the files');
    } catch (error) {
      logError(error);
    }
  }

  function onFileChange(name: string): void {
    const parts = name.split(sep);

    if (parts.some((part) => SKIPPED_FOLDERS.has(part))) {
      return;
    }

    const base = parts.at(-1) ?? '';

    if (PROJECT_FILE.test(base)) {
      scheduleReload(base);
    } else if (SOURCE_FILE.test(base)) {
      if (features.typecheck) {
        scheduleTypecheck(settings.typecheck.debounce);
      }

      if (features.lint && settings.lint.project) {
        scheduleProjectLint(PROJECT_LINT_DELAY);
      }
    }
  }

  function scheduleReload(base: string): void {
    if (closing) {
      return;
    }

    if (/^bun\.lockb?$/.test(base)) {
      lastAudit = 0;
    }

    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(reloadProject, RELOAD_DELAY);
  }

  function reloadProject(): void {
    project = readProject(root);
    lintCaches.clear();
    applyFeatures();
  }

  function scheduleLint(path: string, delay: number): void {
    if (closing) {
      return;
    }

    clearTimeout(lintTimers.get(path));

    lintTimers.set(
      path,
      setTimeout(() => {
        lintTimers.delete(path);
        lintWaiting.add(path);
        startLints();
      }, delay),
    );
  }

  function startLints(): void {
    for (const path of lintWaiting) {
      if (lintsActive >= LINT_CONCURRENCY) {
        return;
      }

      lintWaiting.delete(path);
      lintsActive += 1;
      void lintDocument(path).finally(endLint);
    }
  }

  function endLint(): void {
    lintsActive -= 1;
    startLints();
  }

  async function lintDocument(path: string): Promise<void> {
    const document = documents.get(path);

    if (document === undefined || !features.lint || !SOURCE_FILE.test(path)) {
      return;
    }

    const { version, text } = document;

    lintRuns.get(path)?.stop();

    const run = runner.run(buildLintArgs(path, false), { cwd: root, stdin: text });

    lintRuns.set(path, run);

    const outcome = await run.outcome;

    if (lintRuns.get(path) === run) {
      lintRuns.delete(path);
    }

    if (outcome === undefined || documents.get(path)?.version !== version) {
      return;
    }

    const report = parseLintOutput(outcome.stdout.trim() === '' ? outcome.stderr : outcome.stdout);

    if ('failure' in report) {
      lintCaches.delete(path);
      store.set(path, 'lint', []);
      reportFailure('bun lint', report);

      return;
    }

    clearFailure('bun lint');
    lintCaches.set(path, { version, messages: report.messages, fixable: report.fixable });
    store.set(path, 'lint', buildLintDiagnostics(report.messages, text));
  }

  function scheduleProjectLint(delay: number): void {
    if (closing) {
      return;
    }

    clearTimeout(projectLintTimer);
    projectLintTimer = setTimeout(() => void lintProject(), delay);
  }

  async function lintProject(): Promise<void> {
    if (!features.lint || !settings.lint.project) {
      return;
    }

    projectLintRun?.stop();

    const run = runner.run(buildProjectLintArgs(), { cwd: root });

    projectLintRun = run;

    const end = await beginProgress('bun lint');
    const outcome = await run.outcome;

    if (projectLintRun !== run || outcome === undefined) {
      end();

      return;
    }

    projectLintRun = undefined;

    const report = parseProjectLintOutput(
      outcome.stdout.trim() === '' ? outcome.stderr : outcome.stdout,
    );

    if (!(report instanceof Map)) {
      reportFailure('bun lint', report);
      end('could not run');

      return;
    }

    clearFailure('bun lint');

    const next = new Map<string, Diagnostic[]>();

    for (const [path, messages] of report) {
      next.set(path, buildLintDiagnostics(messages, readText(path)));
    }

    for (const path of projectLint.keys()) {
      if (!next.has(path) && !documents.has(path)) {
        store.set(path, 'lint', []);
      }
    }

    projectLint.clear();

    for (const [path, diagnostics] of next) {
      projectLint.set(path, diagnostics);

      if (!documents.has(path)) {
        store.set(path, 'lint', diagnostics);
      }
    }

    const count = [...next.values()].reduce((total, diagnostics) => total + diagnostics.length, 0);

    end(count === 0 ? 'no problems' : `${count} problems`);
  }

  async function runCoverage(testPath?: string): Promise<void> {
    if (!features.coverage) {
      showMessage(MESSAGE_TYPE.warning, 'Test coverage is off: lsp.bun.settings.coverage.enabled');

      return;
    }

    coverageRun?.stop();

    const cwd = testPath === undefined ? root : findTestFolder(root, testPath);
    const directory = readCoverageDir(cwd);
    const lcovPath = resolve(directory, 'lcov.info');
    const previous = readText(lcovPath);

    rmSync(lcovPath, { force: true });

    const run = runner.run(buildCoverageArgs(directory, testPath), { cwd, limit: OUTPUT_LIMIT });

    coverageRun = run;

    const label = `bun test --coverage${testPath === undefined ? '' : ` ${relative(root, testPath)}`}`;
    const end = await beginProgress(label);
    const outcome = await run.outcome;
    const files = parseLcov(readText(lcovPath), cwd);

    if (files.size === 0 && previous !== '') {
      restoreReport(lcovPath, previous);
    }

    if (coverageRun !== run || outcome === undefined) {
      end();

      return;
    }

    coverageRun = undefined;

    if (files.size === 0) {
      const failure =
        outcome.exitCode === 0
          ? 'no file was covered'
          : parseToolFailure(`${outcome.stdout}\n${outcome.stderr}`).failure;

      end('could not run');
      showMessage(MESSAGE_TYPE.error, `${label}: ${failure}`);

      return;
    }

    const summary = formatCoverageSummary(files);

    end(summary);
    showMessage(MESSAGE_TYPE.info, `${label}: ${summary}. Written to ${relative(root, lcovPath)}.`);
  }

  async function validateLintConfig(): Promise<void> {
    if ([...documents.keys()].some((path) => SOURCE_FILE.test(path))) {
      return;
    }

    const probe = resolve(root, 'zed-bun-config-check.ts');
    const outcome = await runner.run(buildLintArgs(probe, false), { cwd: root, stdin: '' }).outcome;

    if (outcome === undefined || !features.lint) {
      return;
    }

    const report = parseLintOutput(outcome.stdout.trim() === '' ? outcome.stderr : outcome.stdout);

    if ('failure' in report) {
      reportFailure('bun lint', report);
    } else {
      clearFailure('bun lint');
    }
  }

  function readRules(): Promise<Map<string, Rule>> {
    rules ??= runner.run(buildRulesArgs(), { cwd: isolatedFolder() }).outcome.then((outcome) => {
      const known = parseRules(outcome?.stdout ?? '');

      if (known.size === 0) {
        rules = undefined;
      }

      return known;
    });

    return rules;
  }

  function isEnabled(feature: keyof Features): boolean {
    return features[feature];
  }

  async function updateBunfig(path: string): Promise<void> {
    const document = documents.get(path);

    if (document === undefined || !features.bunfig || basename(path) !== 'bunfig.toml') {
      return;
    }

    const { version } = document;
    const known = await readRules();
    const current = documents.get(path);

    if (current?.version !== version || !isEnabled('bunfig')) {
      return;
    }

    store.set(path, 'bunfig', buildBunfigDiagnostics(current.text, known));
  }

  function schedulePackages(delay: number): void {
    if (closing) {
      return;
    }

    clearTimeout(packagesTimer);
    packagesTimer = setTimeout(() => void checkPackages(), delay);
  }

  async function checkPackages(): Promise<void> {
    if (!features.packages) {
      return;
    }

    const lockfile = readLockfile(readText(resolve(root, 'bun.lock')));

    if (lockfile === undefined) {
      return;
    }

    packagesCheck += 1;

    const check = packagesCheck;

    registry = readRegistry(readRegistrySources(root));

    const workspaces = lockfile.workspaces.map((workspace) => {
      const path = resolve(root, workspace.path, 'package.json');
      const text = documents.get(path)?.text ?? readText(path);
      const declared = findDeclaredDependencies(text);

      return {
        path,
        text,
        declared,
        installed: readInstalled(lockfile, workspace, declared, registry),
      };
    });

    const publish = (): void => {
      if (!features.packages) {
        return;
      }

      const flagged = new Set<string>();

      for (const { path, text, declared, installed } of workspaces) {
        const diagnostics = buildPackageDiagnostics(
          text,
          declared,
          installed,
          (name, version) => facts.get(factKey(name, version)),
          settings.packages.outdated,
        );

        if (diagnostics.length > 0) {
          flagged.add(path);
        }

        store.set(path, 'packages', diagnostics);
      }

      for (const path of store.paths('packages')) {
        if (!flagged.has(path)) {
          store.set(path, 'packages', []);
        }
      }
    };

    publish();

    const current = new Set<string>();
    const wanted = new Map<string, [string, string]>();

    for (const { installed } of workspaces) {
      for (const [name, { version, asked }] of installed) {
        if (version === undefined || !asked) {
          continue;
        }

        const key = factKey(name, version);

        current.add(key);

        if (Date.now() - (factsFetched.get(key) ?? 0) > AUDIT_INTERVAL) {
          wanted.set(key, [name, version]);
        }
      }
    }

    for (const key of facts.keys()) {
      if (current.has(key)) {
        continue;
      }

      facts.delete(key);
      factsFetched.delete(key);
    }

    if (wanted.size === 0) {
      return;
    }

    const end = await beginProgress('npm registry');
    const queue = [...wanted];

    const fetchNext = async (): Promise<void> => {
      const next = queue.shift();

      if (next === undefined || closing) {
        return;
      }

      const [key, [name, version]] = next;

      await fetchFacts(key, name, version);
      await fetchNext();
    };

    await Promise.all(Array.from({ length: 8 }, fetchNext));
    end(`${wanted.size} packages`);

    if (check === packagesCheck) {
      publish();
    }
  }

  function factKey(name: string, version: string): string {
    return `${registry.url ?? ''} ${name}@${version}`;
  }

  function fetchFacts(key: string, name: string, version: string): Promise<void> {
    const known = factsFetching.get(key);
    const { url } = registry;

    if (known !== undefined || url === undefined) {
      return known ?? Promise.resolve();
    }

    const fetching = (async () => {
      const [tags, manifest] = await Promise.all([
        fetchJson(buildDistTagsUrl(url, name)),
        fetchJson(buildManifestUrl(url, name, version)),
      ]);

      if (tags === undefined && manifest === undefined) {
        return;
      }

      const tagged = isRecord(tags)
        ? Object.fromEntries(
            Object.entries(tags).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : {};

      const deprecated =
        isRecord(manifest) && typeof manifest['deprecated'] === 'string'
          ? manifest['deprecated']
          : undefined;

      facts.set(key, { tags: tagged, deprecated });
      factsFetched.set(key, Date.now());
    })().finally(() => factsFetching.delete(key));

    factsFetching.set(key, fetching);

    return fetching;
  }

  function scheduleAudit(delay: number): void {
    if (closing) {
      return;
    }

    clearTimeout(auditTimer);
    auditTimer = setTimeout(() => void audit(), delay);
  }

  async function audit(): Promise<void> {
    if (!features.audit) {
      return;
    }

    auditRun?.stop();

    const run = runner.run(buildAuditArgs(), { cwd: root });

    auditRun = run;

    const end = await beginProgress('bun audit');
    const outcome = await run.outcome;

    if (auditRun !== run || outcome === undefined) {
      end();

      return;
    }

    auditRun = undefined;
    lastAudit = Date.now();

    const advisories = parseAudit(outcome.stdout);
    const lockfile = readLockfile(readText(resolve(root, 'bun.lock')));

    if (advisories === undefined || lockfile === undefined) {
      const reason =
        advisories === undefined
          ? parseToolFailure(`${outcome.stdout}\n${outcome.stderr}`).failure
          : 'bun.lock does not parse';

      log(`bun audit: ${reason}`);
      end('could not run');

      return;
    }

    const flagged = new Set<string>();

    for (const workspace of lockfile.workspaces) {
      const path = resolve(root, workspace.path, 'package.json');
      const text = documents.get(path)?.text ?? readText(path);
      const exposures = findExposures(lockfile, workspace, advisories);
      const diagnostics = buildAuditDiagnostics(text, exposures, settings.audit.level);

      if (diagnostics.length > 0) {
        flagged.add(path);
      }

      store.set(path, 'audit', diagnostics);
    }

    for (const path of store.paths('audit')) {
      if (!flagged.has(path)) {
        store.set(path, 'audit', []);
      }
    }

    end(advisories.size === 0 ? 'no advisories' : `${advisories.size} vulnerable packages`);
  }

  function documentOf(params: unknown): Document | undefined {
    if (!isRecord(params) || !isRecord(params['textDocument'])) {
      return undefined;
    }

    const path = pathOf(params['textDocument']['uri']);

    return path === undefined ? undefined : documents.get(path);
  }

  function offsetOf(document: Document, params: unknown): number | undefined {
    const position = isRecord(params) ? params['position'] : undefined;

    if (!isPosition(position)) {
      return undefined;
    }

    return offsetAt(createLineStarts(document.text), document.text, position);
  }

  async function fixDocument(path: string, text: string): Promise<string | undefined> {
    const outcome = await runner.run(buildLintArgs(path, true), { cwd: root, stdin: text }).outcome;

    if (outcome === undefined) {
      return undefined;
    }

    const report = parseLintOutput(outcome.stdout);

    return 'failure' in report ? undefined : report.output;
  }

  function scheduleTypecheck(delay: number): void {
    if (closing) {
      return;
    }

    clearTimeout(typecheckTimer);
    typecheckTimer = setTimeout(() => void typecheck(), delay);
  }

  async function typecheck(): Promise<void> {
    if (!features.typecheck) {
      return;
    }

    typecheckRun?.stop();

    const cwd = tools.noScript ? root : isolatedFolder();
    const run = runner.run(buildCheckArgs(settings, project, tools.noScript), { cwd });

    typecheckRun = run;

    const end = await beginProgress('bun check');
    const outcome = await run.outcome;

    if (typecheckRun !== run || outcome === undefined) {
      end();

      return;
    }

    typecheckRun = undefined;

    const all = parseCheckOutput(outcome.stdout);
    const problems = all.filter((problem) => !isInDependencies(problem));

    if (all.length === 0 && outcome.exitCode !== 0) {
      reportFailure('bun check', parseToolFailure(`${outcome.stdout}\n${outcome.stderr}`));
      end('could not run');

      return;
    }

    clearFailure('bun check');

    const next = buildTypeDiagnostics(problems, 'bun check');

    for (const path of typeDiagnostics.keys()) {
      if (!next.has(path)) {
        store.set(path, 'typecheck', []);
      }
    }

    typeDiagnostics.clear();

    for (const [path, diagnostics] of next) {
      typeDiagnostics.set(path, diagnostics);
      store.set(path, 'typecheck', isLeftToEditor(path) ? [] : diagnostics);
    }

    for (const path of keptShown) {
      if (!next.has(path)) {
        forgetShown(path);
      }
    }

    if (all.length > problems.length) {
      log(`bun check leaves out the type errors in node_modules: ${all.length - problems.length}`);
    }

    end(problems.length === 0 ? 'no type errors' : `${problems.length} type errors`);
    await checkAot();
  }

  async function checkAot(): Promise<void> {
    const entries = settings.typecheck.aot;

    if (entries.length === 0 || !tools.aot) {
      store.clear('aot');

      return;
    }

    aotRun?.stop();

    const run = runner.run(buildAotArgs(entries), { cwd: root });

    aotRun = run;

    const outcome = await run.outcome;

    if (aotRun !== run || outcome === undefined) {
      return;
    }

    aotRun = undefined;

    if (typecheckRun !== undefined || !features.typecheck) {
      return;
    }

    const all = parseCheckOutput(outcome.stdout);
    const problems = all.filter((problem) => isAotProblem(problem) && !isInDependencies(problem));
    const next = buildTypeDiagnostics(problems, 'bun check --aot');

    for (const path of store.paths('aot')) {
      if (!next.has(path)) {
        store.set(path, 'aot', []);
      }
    }

    for (const [path, diagnostics] of next) {
      store.set(path, 'aot', diagnostics);
    }

    const typeErrors = all.filter((problem) => !isAotProblem(problem)).length;
    const blocked = typeErrors > 0 ? `, and stopped at ${typeErrors} type errors` : '';

    log(`bun check --aot ${entries.join(' ')}: ${problems.length} problems${blocked}`);
  }

  function buildTypeDiagnostics(
    problems: TypeProblem[],
    source: string,
  ): Map<string, Diagnostic[]> {
    const next = new Map<string, Diagnostic[]>();
    const files = new Map<string, { text: string; starts: number[] }>();

    for (const problem of problems) {
      const path = resolve(root, problem.path);
      let file = files.get(path);

      if (file === undefined) {
        const text = readText(path);

        file = { text, starts: createLineStarts(text) };
        files.set(path, file);
      }

      const { text, starts } = file;
      const offset = (starts[problem.line - 1] ?? 0) + problem.column - 1;
      const start = { line: problem.line - 1, character: problem.column - 1 };
      let diagnostics = next.get(path);

      if (diagnostics === undefined) {
        diagnostics = [];
        next.set(path, diagnostics);
      }

      diagnostics.push({
        range: { start, end: positionAt(starts, wordEnd(text, offset)) },
        severity: problem.category === 'error' ? SEVERITY.error : SEVERITY.warning,
        source,
        code: problem.code,
        message: problem.message,
      });
    }

    return next;
  }

  function isLeftToEditor(path: string): boolean {
    return !settings.typecheck.openFiles && leftToEditor.has(path) && !keptShown.has(path);
  }

  function leaveToEditor(path: string): void {
    if (closing) {
      return;
    }

    clearTimeout(leaveTimers.get(path));

    if (settings.typecheck.openFiles || keptShown.has(path)) {
      return;
    }

    leaveTimers.set(
      path,
      setTimeout(() => {
        leaveTimers.delete(path);

        if (!documents.has(path)) {
          return;
        }

        leftToEditor.set(path, Date.now());
        store.set(path, 'typecheck', isLeftToEditor(path) ? [] : (typeDiagnostics.get(path) ?? []));
      }, leaveDelay),
    );
  }

  function forgetShown(path: string): void {
    if (keptShown.delete(path) && documents.has(path)) {
      leaveToEditor(path);
    }
  }

  function takeBack(path: string): void {
    clearTimeout(leaveTimers.get(path));
    leaveTimers.delete(path);

    const left = leftToEditor.get(path);

    leftToEditor.delete(path);

    if (
      left !== undefined &&
      Date.now() - left < CLOSED_BY_VIEW &&
      (typeDiagnostics.get(path)?.length ?? 0) > 0
    ) {
      keptShown.add(path);
    }

    store.set(path, 'typecheck', typeDiagnostics.get(path) ?? []);
  }

  async function runTests(path: string, selection?: Selection, openReport = false): Promise<void> {
    if (!features.test) {
      showMessage(MESSAGE_TYPE.warning, 'bun test runs are off: lsp.bun.settings.test.enabled');

      return;
    }

    testRuns.get(path)?.stop();
    reportCount += 1;

    const cwd = findTestFolder(root, path);
    const reportPath = join(isolatedFolder(), `${reportCount}.xml`);

    const run = runner.run(buildTestArgs(path, reportPath, selection), {
      cwd,
      limit: OUTPUT_LIMIT,
    });

    testRuns.set(path, run);

    const name = selection === undefined ? undefined : formatSelection(selection);
    const label = `bun test ${relative(root, path)}${name === undefined ? '' : ` -t ${JSON.stringify(name)}`}`;
    const end = await beginProgress(label);
    const outcome = await run.outcome;
    const xml = readText(reportPath);

    rmSync(reportPath, { force: true });

    if (testRuns.get(path) === run) {
      testRuns.delete(path);
    }

    if (outcome === undefined) {
      end();

      return;
    }

    const report = parseJunit(xml, cwd, path);
    const source = documents.get(path)?.text ?? readText(path);
    const context = { label, root, testPath: path, ranAt: new Date(), name, source };
    const total = report.passed + report.failed + report.skipped;

    if (total === 0 && outcome.exitCode !== 0) {
      const failure = parseToolFailure(`${outcome.stdout}\n${outcome.stderr}`);

      const line =
        failure.path !== undefined && resolve(cwd, failure.path) === path ? failure.line : 1;

      const start = { line: (line ?? 1) - 1, character: 0 };

      store.set(path, 'test', [
        {
          range: { start, end: start },
          severity: SEVERITY.error,
          source: 'bun test',
          message: failure.failure,
        },
      ]);

      end('could not run');
      showMessage(MESSAGE_TYPE.error, `${label}: ${failure.failure}`);

      writeReport(
        path,
        formatRunFailure(context, `${outcome.stdout}\n${outcome.stderr}`),
        true,
        openReport,
      );

      return;
    }

    const kept =
      name === undefined
        ? []
        : (testFailures.get(path) ?? []).filter((failure) => !report.ran.includes(failure.name));

    const failures = [...kept, ...report.failures];

    testFailures.set(path, failures);

    const text = documents.get(path)?.text ?? readText(path);
    const starts = createLineStarts(text);

    store.set(
      path,
      'test',
      failures.map((failure) => {
        const start = { line: failure.line - 1, character: failure.column - 1 };
        const offset = (starts[start.line] ?? 0) + start.character;

        return {
          range: { start, end: positionAt(starts, wordEnd(text, offset)) },
          severity: SEVERITY.error,
          source: 'bun test',
          message: `${failure.name}: ${failure.message}`,
        };
      }),
    );

    const summary = [
      `${report.passed} passed`,
      `${report.failed} failed`,
      ...(report.skipped > 0 && name === undefined ? [`${report.skipped} skipped`] : []),
    ].join(', ');

    end(summary);
    log(`${label}: ${summary}`);

    if (report.failed > 0) {
      showMessage(MESSAGE_TYPE.warning, `${label}: ${summary}`);
    }

    writeReport(path, formatTestReport(report, context), report.failed > 0, openReport);
  }

  function writeReport(testPath: string, text: string, failed: boolean, asked: boolean): void {
    let reportPath: string;

    try {
      const folder = openPrivateFolder('zed-bun-reports');

      reportPath = join(folder, `${basename(testPath)}-${Bun.hash(testPath).toString(36)}.md`);
      writeFileSync(reportPath, text);

      if (reports.size === 0) {
        removeOldReports(folder);
      }
    } catch (error) {
      logError(error);

      return;
    }

    reports.set(testPath, reportPath);

    const open = settings.test.openReport;

    if (asked || open === 'always' || (open === 'onFailure' && failed)) {
      void showReport(testPath);
    }
  }

  async function showReport(testPath: string): Promise<void> {
    const reportPath = reports.get(testPath);

    if (reportPath === undefined) {
      return;
    }

    if (!showDocumentSupported) {
      showMessage(MESSAGE_TYPE.info, `The test report is ${reportPath}`);

      return;
    }

    try {
      await connection.request('window/showDocument', {
        uri: pathToFileURL(reportPath).href,
        takeFocus: true,
      });
    } catch (error) {
      logError(error);
    }
  }

  async function codeActions(params: unknown): Promise<CodeAction[]> {
    if (!isRecord(params) || !isRecord(params['textDocument'])) {
      return [];
    }

    const path = pathOf(params['textDocument']['uri']);
    const document = path === undefined ? undefined : documents.get(path);

    if (path === undefined || document === undefined) {
      return [];
    }

    const { uri, text, version } = document;
    const context = isRecord(params['context']) ? params['context'] : {};
    const only = Array.isArray(context['only']) ? context['only'].map(String) : undefined;

    const wants = (kind: string): boolean =>
      only === undefined || only.some((wanted) => kind === wanted || kind.startsWith(`${wanted}.`));

    const range = params['range'];

    if (!isRange(range)) {
      return [];
    }

    const actions: CodeAction[] = [];

    if (features.lint && SOURCE_FILE.test(path)) {
      const cache = lintCaches.get(path);
      const current = cache?.version === version ? cache : undefined;
      const onFormat = only?.every((kind) => kind.startsWith('source.fixAll')) === true;

      const fixes =
        current === undefined || onFormat
          ? []
          : buildLintActions(current.messages, text, uri, range, settings.lint.disableRuleActions);

      if (wants('quickfix')) {
        actions.push(...fixes);
      }

      if (wants(FIX_ALL) && (onFormat || (fixes.length > 0 && current?.fixable === true))) {
        let output: string | undefined;

        if (onFormat) {
          output = await fixDocument(path, text);
        } else if (current !== undefined) {
          current.output ??= fixDocument(path, text);
          output = await current.output;
        }

        if (documents.get(path)?.version !== version) {
          return [];
        }

        const fixAll = buildFixAllAction(uri, text, output);

        if (fixAll !== undefined) {
          actions.push(fixAll);
        }
      }

      if (!onFormat && current !== undefined && fixes.length > 0 && wants('quickfix')) {
        const everything = buildFixEverythingAction(uri, text, current.messages);

        if (everything !== undefined) {
          actions.push(everything);
        }
      }
    }

    const scope =
      (features.test || features.coverage) && wants('source') && TEST_FILE.test(path)
        ? findTestScope(text, offsetAt(createLineStarts(text), text, range.start))
        : undefined;

    const inTest = scope !== undefined && (scope.test !== undefined || scope.inSuite);

    if (features.test && scope !== undefined && inTest) {
      const { suites, test } = scope;

      if (suites !== undefined && test !== undefined) {
        const selection = { names: [...suites, test], block: false };

        actions.push(
          createCommandAction(`Run this test: ${formatSelection(selection)}`, RUN_TESTS, [
            uri,
            selection,
          ]),
        );
      }

      if (suites !== undefined && suites.length > 0) {
        const selection = { names: suites, block: true };

        actions.push(
          createCommandAction(
            `Run the tests in this describe block: ${formatSelection(selection)}`,
            RUN_TESTS,
            [uri, selection],
          ),
        );
      }

      actions.push(createCommandAction('Run the tests in this file', RUN_TESTS, [uri]));
      actions.push(createCommandAction('Open the test report', OPEN_REPORT, [uri]));
    }

    if (features.coverage && inTest) {
      actions.push(
        createCommandAction('Run the tests in this file with coverage', RUN_COVERAGE, [uri]),
      );

      actions.push(createCommandAction('Run all the tests with coverage', RUN_COVERAGE, []));
    }

    if (features.packages && isPackageJson(path) && wants('quickfix')) {
      actions.push(...buildPackageActions(path, document, range));
    }

    return versionEdits(actions, uri, version);
  }

  function versionEdits(actions: CodeAction[], uri: string, version: number): CodeAction[] {
    if (!versionedEditsSupported) {
      return actions;
    }

    return actions.map((action) => {
      const edits = action.edit?.changes?.[uri];

      if (edits === undefined) {
        return action;
      }

      return { ...action, edit: { documentChanges: [{ textDocument: { uri, version }, edits }] } };
    });
  }

  function buildPackageActions(path: string, document: Document, range: Range): CodeAction[] {
    const lockfile = readLockfile(readText(resolve(root, 'bun.lock')));

    const workspace = lockfile?.workspaces.find(
      (candidate) => resolve(root, candidate.path, 'package.json') === path,
    );

    if (lockfile === undefined || workspace === undefined) {
      return [];
    }

    const declared = findDeclaredDependencies(document.text);
    const latest = new Map<string, string>();

    for (const [name, { version }] of readInstalled(lockfile, workspace, declared, registry)) {
      const known = version === undefined ? undefined : facts.get(factKey(name, version));

      const newer =
        version === undefined || known === undefined ? undefined : findNewer(version, known.tags);

      if (newer !== undefined) {
        latest.set(name, newer.version);
      }
    }

    return buildUpdateActions(document.uri, document.text, declared, latest, range);
  }

  async function beginProgress(title: string): Promise<(message?: string) => void> {
    if (!progressSupported) {
      return () => undefined;
    }

    progressCount += 1;

    const token = `zed-bun-${progressCount}`;

    try {
      await connection.request('window/workDoneProgress/create', { token });
    } catch {
      return () => undefined;
    }

    connection.notify('$/progress', { token, value: { kind: 'begin', title } });

    return (message) => {
      connection.notify('$/progress', {
        token,
        value: { kind: 'end', ...(message === undefined ? {} : { message }) },
      });
    };
  }

  function showMessage(type: number, message: string): void {
    connection.notify('window/showMessage', { type, message });
  }

  function reportFailure(tool: string, failure: ToolFailure): void {
    const shown = shownFailures.get(tool)?.failure;

    log(`${tool}: ${failure.failure}`);
    shownFailures.set(tool, failure);
    markFailures();

    if (shown !== failure.failure) {
      showMessage(MESSAGE_TYPE.warning, `${tool} could not run: ${failure.failure}`);
    }
  }

  function clearFailure(tool: string): void {
    if (shownFailures.delete(tool)) {
      markFailures();
    }
  }

  function markFailures(): void {
    const marks = new Map<string, Diagnostic[]>(store.paths('failure').map((path) => [path, []]));

    for (const [tool, { failure, path, line = 1, column = 1 }] of shownFailures) {
      if (path === undefined) {
        continue;
      }

      const file = resolve(root, path);
      const start = { line: line - 1, character: column - 1 };

      marks.set(file, [
        ...(marks.get(file) ?? []),
        { range: { start, end: start }, severity: SEVERITY.error, source: tool, message: failure },
      ]);
    }

    for (const [path, diagnostics] of marks) {
      store.set(path, 'failure', diagnostics);
    }
  }

  function close(): void {
    if (closing) {
      return;
    }

    closing = true;

    const timers = [typecheckTimer, reloadTimer, projectLintTimer, auditTimer, packagesTimer];

    for (const timer of [...timers, ...lintTimers.values(), ...leaveTimers.values()]) {
      clearTimeout(timer);
    }

    lintWaiting.clear();
    watcher?.close();
    watcher = undefined;
    runner.stopAll();

    if (toolFolder !== undefined) {
      rmSync(toolFolder, { recursive: true, force: true });
    }
  }

  connection.onRequest('initialize', (params) => {
    if (isRecord(params)) {
      root = readRoot(params) ?? root;
      settings = readSettings(params['initializationOptions']);
      settingsKey = JSON.stringify(settings);

      const capabilities = isRecord(params['capabilities']) ? params['capabilities'] : {};
      const window = isRecord(capabilities['window']) ? capabilities['window'] : {};

      progressSupported = window['workDoneProgress'] === true;

      const showDocument = isRecord(window['showDocument']) ? window['showDocument'] : {};

      showDocumentSupported = showDocument['support'] === true;

      const workspace = isRecord(capabilities['workspace']) ? capabilities['workspace'] : {};
      const tokens = isRecord(workspace['semanticTokens']) ? workspace['semanticTokens'] : {};

      tokenRefreshSupported = tokens['refreshSupport'] === true;

      const edits = isRecord(workspace['workspaceEdit']) ? workspace['workspaceEdit'] : {};

      versionedEditsSupported = edits['documentChanges'] === true;

      const watched = isRecord(workspace['didChangeWatchedFiles'])
        ? workspace['didChangeWatchedFiles']
        : {};

      watchRegistrationSupported =
        watched['dynamicRegistration'] === true && watched['relativePatternSupport'] === true;

      const text = isRecord(capabilities['textDocument']) ? capabilities['textDocument'] : {};

      formatRegistrationSupported = [text['formatting'], text['rangeFormatting']].every(
        (format) => isRecord(format) && format['dynamicRegistration'] === true,
      );
    }

    project = readProject(root);

    return {
      capabilities: {
        textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
        codeActionProvider: { codeActionKinds: ['quickfix', 'source', FIX_ALL] },
        executeCommandProvider: {
          commands: [RUN_TESTS, OPEN_REPORT, RUN_COVERAGE],
        },
        ...(formatRegistrationSupported
          ? {}
          : { documentFormattingProvider: true, documentRangeFormattingProvider: true }),
        semanticTokensProvider: {
          legend: { tokenTypes: [...TOKEN_TYPES], tokenModifiers: [] },
          full: true,
        },
        completionProvider: { triggerCharacters: ['"', '@', '/'] },
        hoverProvider: true,
      },
      serverInfo: { name: 'zed-bun' },
    };
  });

  connection.onNotification('initialized', () => {
    initialized = true;
    applyFeatures();
  });

  connection.onNotification('workspace/didChangeConfiguration', (params) => {
    if (!isRecord(params)) {
      return;
    }

    const next = readSettings(params['settings']);
    const key = JSON.stringify(next);

    if (key === settingsKey) {
      return;
    }

    settings = next;
    settingsKey = key;

    applyFeatures();
  });

  connection.onNotification('workspace/didChangeWatchedFiles', (params) => {
    const changes = isRecord(params) && Array.isArray(params['changes']) ? params['changes'] : [];

    for (const change of changes) {
      const path = isRecord(change) ? pathOf(change['uri']) : undefined;

      if (path === undefined) {
        continue;
      }

      const name = relative(root, path);

      if (name !== '' && !name.startsWith('..') && !isAbsolute(name)) {
        onFileChange(name);
      }
    }
  });

  connection.onNotification('textDocument/didOpen', (params) => {
    const item = isRecord(params) && isRecord(params['textDocument']) ? params['textDocument'] : {};
    const path = pathOf(item['uri']);

    if (path === undefined || typeof item['text'] !== 'string') {
      return;
    }

    documents.set(path, {
      uri: String(item['uri']),
      path,
      text: item['text'],
      version: Number(item['version'] ?? 0),
    });

    leaveToEditor(path);

    if (features.lint) {
      scheduleLint(path, 0);
    }

    if (features.bunfig) {
      void updateBunfig(path);
    }

    if (features.audit && isPackageJson(path) && Date.now() - lastAudit > AUDIT_INTERVAL) {
      scheduleAudit(0);
    }

    if (features.packages && isPackageJson(path)) {
      schedulePackages(RELOAD_DELAY);
    }
  });

  connection.onNotification('textDocument/didChange', (params) => {
    if (!isRecord(params) || !isRecord(params['textDocument'])) {
      return;
    }

    const path = pathOf(params['textDocument']['uri']);
    const document = path === undefined ? undefined : documents.get(path);
    const changes = params['contentChanges'];
    const last: unknown = Array.isArray(changes) ? changes.at(-1) : undefined;

    if (path === undefined || document === undefined || !isRecord(last)) {
      return;
    }

    if (typeof last['text'] !== 'string') {
      return;
    }

    document.text = last['text'];
    document.version = Number(params['textDocument']['version'] ?? document.version + 1);
    forgetShown(path);

    if (features.lint && settings.lint.run === 'onType') {
      scheduleLint(path, settings.lint.debounce);
    }

    if (features.bunfig) {
      void updateBunfig(path);
    }
  });

  connection.onNotification('textDocument/didSave', (params) => {
    if (!isRecord(params) || !isRecord(params['textDocument'])) {
      return;
    }

    const path = pathOf(params['textDocument']['uri']);

    if (path === undefined) {
      return;
    }

    if (PROJECT_FILE.test(basename(path))) {
      scheduleReload(basename(path));
    }

    if (!SOURCE_FILE.test(path)) {
      return;
    }

    if (features.lint && settings.lint.run === 'onSave') {
      scheduleLint(path, 0);
    }

    if (features.typecheck) {
      scheduleTypecheck(settings.typecheck.debounce);
    }

    if (features.lint && settings.lint.project) {
      scheduleProjectLint(PROJECT_LINT_DELAY);
    }

    if (features.test && settings.test.runOnSave && TEST_FILE.test(path)) {
      void runTests(path);
    }
  });

  connection.onNotification('textDocument/didClose', (params) => {
    if (!isRecord(params) || !isRecord(params['textDocument'])) {
      return;
    }

    const path = pathOf(params['textDocument']['uri']);

    if (path === undefined) {
      return;
    }

    clearTimeout(lintTimers.get(path));
    lintTimers.delete(path);
    lintWaiting.delete(path);
    lintRuns.get(path)?.stop();
    lintRuns.delete(path);
    lintCaches.delete(path);
    store.set(path, 'lint', projectLint.get(path) ?? []);
    documents.delete(path);
    takeBack(path);
  });

  onReadyRequest('textDocument/codeAction', codeActions);

  onReadyRequest('textDocument/completion', async (params) => {
    const document = documentOf(params);

    if (document === undefined || !features.bunfig || basename(document.path) !== 'bunfig.toml') {
      return null;
    }

    const offset = offsetOf(document, params);
    const context = offset === undefined ? undefined : findCompletionContext(document.text, offset);

    if (context === undefined) {
      return null;
    }

    return {
      isIncomplete: context.kind === 'rule',
      items: buildCompletions(context, await readRules(), document.text, offset ?? context.start),
    };
  });

  onReadyRequest('textDocument/hover', async (params) => {
    const document = documentOf(params);

    if (document === undefined || !features.bunfig || basename(document.path) !== 'bunfig.toml') {
      return null;
    }

    const offset = offsetOf(document, params);
    const key = offset === undefined ? undefined : findRuleAt(document.text, offset);
    const rule = key === undefined ? undefined : (await readRules()).get(key.name);

    if (key === undefined || rule === undefined) {
      return null;
    }

    const starts = createLineStarts(document.text);

    return {
      contents: { kind: 'markdown', value: formatRuleDocs(rule) },
      range: { start: positionAt(starts, key.start), end: positionAt(starts, key.end) },
    };
  });

  onReadyRequest('workspace/executeCommand', (params) => {
    if (!isRecord(params)) {
      return null;
    }

    const args = Array.isArray(params['arguments']) ? params['arguments'] : [];
    const path = pathOf(args[0]);

    if (params['command'] === RUN_TESTS && path !== undefined) {
      void runTests(path, readSelection(args[1]));
    } else if (params['command'] === RUN_COVERAGE) {
      void runCoverage(path);
    } else if (params['command'] === OPEN_REPORT && path !== undefined) {
      if (reports.has(path)) {
        void showReport(path);
      } else {
        void runTests(path, undefined, true);
      }
    }

    return null;
  });

  async function formatDocument(params: unknown, ranged: boolean): Promise<unknown> {
    const document = documentOf(params);

    if (document === undefined || !features.format) {
      return null;
    }

    const { text, version } = document;
    let range: { start: number; end: number } | undefined;

    if (ranged) {
      const lspRange = isRecord(params) && isRange(params['range']) ? params['range'] : undefined;

      if (lspRange === undefined) {
        return null;
      }

      const starts = createLineStarts(text);

      range = {
        start: offsetAt(starts, text, lspRange.start),
        end: offsetAt(starts, text, lspRange.end),
      };
    }

    const outcome = await runner.run(buildFormatArgs(document.path, range), {
      cwd: root,
      stdin: text,
    }).outcome;

    if (outcome === undefined || documents.get(document.path)?.version !== version) {
      return null;
    }

    if (outcome.exitCode !== 0) {
      log(
        `bun fmt ${relative(root, document.path)}: ${parseToolFailure(outcome.stdout + outcome.stderr).failure}`,
      );

      return null;
    }

    return buildFormatEdits(text, outcome.stdout);
  }

  onReadyRequest('textDocument/formatting', (params) => formatDocument(params, false));

  onReadyRequest('textDocument/rangeFormatting', (params) => formatDocument(params, true));

  onReadyRequest('textDocument/semanticTokens/full', (params) => {
    const document = documentOf(params);

    if (document === undefined || !features.shell || !SOURCE_FILE.test(document.path)) {
      return { data: [] };
    }

    return { data: encodeTokens(document.text, findShellTokens(document.text)) };
  });

  connection.onRequest('shutdown', () => {
    close();

    return null;
  });

  connection.onNotification('exit', () => {
    close();
    process.exit(0);
  });

  return { close };
}

function readRoot(params: Record<string, unknown>): string | undefined {
  const folders = params['workspaceFolders'];
  const first: unknown = Array.isArray(folders) ? folders[0] : undefined;

  return (
    pathOf(params['rootUri']) ??
    (isRecord(first) ? pathOf(first['uri']) : undefined) ??
    (typeof params['rootPath'] === 'string' ? params['rootPath'] : undefined)
  );
}

function pathOf(uri: unknown): string | undefined {
  if (typeof uri !== 'string' || !uri.startsWith('file:')) {
    return undefined;
  }

  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

function readSelection(value: unknown): Selection | undefined {
  if (typeof value === 'string') {
    return { names: [value], block: false };
  }

  if (!isRecord(value) || !Array.isArray(value['names'])) {
    return undefined;
  }

  const names = value['names'].filter((name): name is string => typeof name === 'string');

  return names.length === 0 ? undefined : { names, block: value['block'] === true };
}

function createCommandAction(title: string, command: string, args: unknown[]): CodeAction {
  return { title, kind: 'source', command: { title, command, arguments: args } };
}

async function fetchJson(url: string): Promise<unknown> {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });

    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

function isPackageJson(path: string): boolean {
  return basename(path) === 'package.json';
}

function onOff(value: boolean): string {
  return value ? 'on' : 'off';
}

function restoreReport(path: string, text: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  } catch (error) {
    logError(error);
  }
}

function removeOldReports(folder: string): void {
  const before = Date.now() - REPORT_AGE;

  for (const name of readdirSync(folder)) {
    const path = join(folder, name);

    if (name.endsWith('.md') && statSync(path).mtimeMs < before) {
      rmSync(path, { force: true });
    }
  }
}
