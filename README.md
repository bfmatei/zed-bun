# Bun for Zed

Bun's own tools in [Zed](https://zed.dev): type errors across the whole project, lint problems as you type, tests that run from the code and mark where they fail, a test report and coverage, a Bun debugger, help with `bunfig.toml`, the state of every dependency in `package.json`, formatting with `bun fmt`, and colours for Bun Shell. Zed's TypeScript server stays as it is; this extension adds what Bun knows.

It has been used with Zed on macOS and a Bun 1.4.6 canary. Linux, Windows and the released Bun 1.4.5 have not been tried in Zed. Bun 1.4.5 lacks `bun lint` and `bun check --aot`, so lint and the `--aot` check need a canary until Bun 1.4.6.

![Zed's Project Diagnostics with a bun audit advisory, a bun check --aot warning, lint problems and a type error, from files that are not open](docs/screenshots/project-diagnostics.png)

## Features

### Problems, before you run anything

- **Type errors in every file.** `bun check` runs when the project opens and again whenever a source file changes on disk, from Zed, git or an agent. The Project Diagnostics panel lists what the type check would fail on. Open files are left to Zed's TypeScript server, so nothing shows twice.
- **Lint as you type.** `bun lint` reads the unsaved text of an open file, and the whole project for the files that are not open.
- **Fixes.** Each lint problem offers its fix, its suggestions, and a comment that turns the rule off for that line. **Fix all auto-fixable bun lint problems** applies every fix, on save too if you ask for it. **Fix all bun lint problems, suggestions included** also applies the changes bun lint only suggests, as `==` to `===`, and is never applied on save.
- **What `bun compile` would report.** With the entry points you compile named in `typecheck.aot`, `bun check --aot` marks what the compile could not resolve ahead of time, an import path or a regular expression built at run time, in the project's own files.

![The code actions on a bun lint problem: its suggestion, a comment that turns the rule off for the line, and the two fix-all actions](docs/screenshots/lint-actions.png)

### Tests

- **Run a test, a describe block or a file** from the code actions inside it. Each failing `expect` is marked with its message, in the file and in the Project Diagnostics panel. A run of some tests leaves the others' results as they were.
- **A test report.** **Open the test report** shows the last run in a Markdown tab: every test under its describe blocks with its result and time, then each failure with its message, expected and received as a diff, a link to its line, and the test's code with the failing line marked. `test.openReport` can open it after every run or after a failure.
- **Coverage.** **Run the tests in this file with coverage**, or **Run all the tests with coverage**, runs `bun test --coverage` and gives the share of lines that ran. It writes `lcov.info` where `bun test --coverage` always does, `coverage/` or the `[test] coverageDir` of `bunfig.toml`, so [Coverage LSP](https://github.com/fargies/coverage-lsp), from Zed's extensions, colours the lines that ran and those that did not. A run that covers nothing says why and leaves the last `lcov.info` in place.

![The code actions inside a test: run the test, its describe block or the file, open the report, and the coverage runs, beside its failing expect](docs/screenshots/test-failure.png)

![The test report in Zed's Markdown preview: each test with its result and time, then each failure with its diff and the test's code](docs/screenshots/test-report.png)

### Debugging

- **A Bun debug adapter**, the one Bun's VS Code extension uses: breakpoints, stepping, variables, the console, launch and attach.
- **One test at a time.** With Bun as a language's debugger, Zed's **debug: bun test ...** entry, in the Cmd+. menu inside a test and behind its gutter button, runs that test under Bun's debugger, and so do Bun tasks. A test under the debugger has no timeout, so stopping at a breakpoint does not fail it.

![Bun's debugger paused at a breakpoint inside a test](docs/screenshots/debugger.png)

### Dependencies and `bunfig.toml`

- **Vulnerable dependencies.** `bun audit` runs as the project opens and when `bun.lock` changes. Each advisory sits on the dependency of `package.json` to upgrade, the vulnerable package itself or the one that brings it in, in every workspace, wherever the version installed is one the advisory is about.
- **The state of each dependency.** A warning when `bun.lock` lacks a dependency or holds a version its range does not allow, so `bun install` is due, and when the installed version is deprecated on npm. A note when a newer version exists, with an action that updates the range and keeps its `^` or `~`. A prerelease is compared with the newest of its own channel, as `canary` or `rc`.
- **`bunfig.toml`.** Rule names complete under `[lint.rules]`, `[lint.overrides.rules]` and inline `rules = { ... }`, with severities after the `=`. Hovering a rule shows what it does, deprecated rules are struck through, and a saved file bun lint cannot read past, an unknown rule or a syntax error, is marked with bun lint's own message.

![The action that updates an outdated dependency in package.json, with its bun audit advisory in the status bar](docs/screenshots/package-json.png)

![Rule names completing in bunfig.toml, deprecated rules struck through, with the documentation of the selected rule](docs/screenshots/bunfig.png)

### Formatting and Bun Shell

- **`bun fmt` as Zed's formatter**, a selection on its own too, for TypeScript, JavaScript, JSON, CSS, HTML, YAML, Markdown and TOML, by the project's `[fmt]`.
- **Bun Shell colours.** Inside `` $`...` `` and `` Bun.$`...` ``, commands, flags, strings, variables and operators get their own colours, through Zed's semantic tokens.

![Bun Shell commands, flags, strings, variables and operators coloured inside $`...`](docs/screenshots/bun-shell.png)

Every part turns itself on where it fits, as `"auto"` in the settings, and the extension does nothing outside a Bun project: one with a `bun.lock`, a `bun.lockb`, a `bunfig.toml` or a `packageManager` naming Bun.

## Requirements

- **Zed 0.205 or later**, for version 0.7.0 of the extension API. The Bun Shell colours need a Zed with the `semantic_tokens` setting.
- **Bun 1.4.5 or later**, on the `PATH` of your login shell or named in `lsp.bun.binary.path`. Formatting and the type check need `bun fmt` and `bun check`. Lint needs `bun lint` and `typecheck.aot` needs `bun check --aot`, which only a canary has until Bun 1.4.6 (`bun upgrade --canary`). With a Bun that lacks one, the extension turns that part off and says so.
- **A text `bun.lock`** for the audit and the dependency checks. A binary `bun.lockb` is not read.

## Installation

In Zed, run **zed: extensions**, search for **Bun** and install it.

Without Zed's registry, a clone of this repository installs a release on macOS: `bun run install:zed` for the version of the clone, or `bun run install:zed v0.1.0`. It builds the extension from that release's tag, which needs the Rust of [Development](#development), and puts it where Zed keeps the extensions it installs. Zed does not update it, so run it again for a new release; it uninstalls as any other.

The first time it starts, the extension downloads its language server and debug adapter, one JavaScript file, from the release of this repository with the extension's version, and keeps it for that version.

## Getting started

These settings in a Bun project's `.zed/settings.json` make Bun its formatter and debugger, colour Bun Shell, and apply lint fixes on save:

```jsonc
{
  "format_on_save": "on",
  "formatter": { "language_server": { "name": "bun" } },
  "code_actions_on_format": { "source.fixAll.bun": true },
  "languages": {
    "TypeScript": { "debuggers": ["Bun"], "semantic_tokens": "combined" },
    "TSX": { "debuggers": ["Bun"], "semantic_tokens": "combined" },
    "JavaScript": { "debuggers": ["Bun"], "semantic_tokens": "combined" },
  },
}
```

- The `formatter` line covers every language. In a project with languages `bun fmt` does not read, set it per language instead.
- `debuggers` belongs in the projects that use Bun: set for every project, it would also claim the npm, Jest and Vitest tasks of the others, which the Bun debugger declines.
- `semantic_tokens` also lets Zed's TypeScript server colour some names, a parameter or a constant, by what they are.

## Code actions

Each action is offered only where it applies, so Zed's code action button marks a line that has something to do. Press Cmd+. (Ctrl+. on Linux) to see them.

| Action                                                                    | Where                                             |
| ------------------------------------------------------------------------- | ------------------------------------------------- |
| Fix this ... problem, a suggestion, Disable ... for this line             | On a lint problem                                 |
| Fix all auto-fixable bun lint problems                                    | On a lint problem, and on save if asked           |
| Fix all bun lint problems, suggestions included                           | On a lint problem, when one has only a suggestion |
| Run this test                                                             | Inside a test                                     |
| Run the tests in this describe block                                      | Inside a describe block                           |
| Run the tests in this file, Open the test report                          | Inside a test or a describe block                 |
| Run the tests in this file with coverage, Run all the tests with coverage | Inside a test or a describe block                 |
| Update ... to ..., Update all ... outdated dependencies                   | On an outdated dependency in `package.json`       |

## Settings

Everything is under `lsp.bun`, in Zed's settings or a project's `.zed/settings.json`. These are the defaults:

```jsonc
{
  "lsp": {
    "bun": {
      // The Bun that runs the server and the debugger, and the tools they start. Without it, the
      // first bun on the PATH of the project's shell.
      // "binary": { "path": "/opt/homebrew/bin/bun" },
      "settings": {
        // A bundle built from this repository, in place of the downloaded one: for working on the
        // extension. dap.Bun.binary does the same for the debug adapter alone.
        // "server": { "path": "/path/to/zed-bun/dist/zed-bun.js" },
        // "auto" turns a part on where it fits: lint where bunfig.toml has a [lint] table, the
        // type check where there is a tsconfig.json, and tests in any Bun project.
        "lint": {
          "enabled": "auto",
          // "onType" lints the unsaved text after each pause; "onSave" waits for a save.
          "run": "onType",
          "debounce": 250,
          // Offer a comment that turns the rule off for one line.
          "disableRuleActions": true,
          // Also lint the whole project, for the files that are not open.
          "project": true,
        },
        "typecheck": {
          "enabled": "auto",
          // Check the projects in references too, like tsc -b. "auto" does when tsconfig.json has references.
          "build": "auto",
          // A tsconfig.json other than the project's root one.
          "project": null,
          // Also report the files you have open, which Zed's TypeScript server already does.
          "openFiles": false,
          "debounce": 300,
          // Entry points bun compile builds, checked with bun check --aot after each type check.
          "aot": [],
        },
        "test": {
          "enabled": "auto",
          // Run a test file's tests each time it is saved.
          "runOnSave": false,
          // Open the report after a run by itself: "never", "onFailure" or "always".
          "openReport": "never",
        },
        // Rule names, their documentation and deprecated rules in bunfig.toml.
        "bunfig": { "enabled": "auto" },
        "audit": {
          // "auto" audits a project with a bun.lock. bun audit asks the npm registry.
          "enabled": "auto",
          // The least severe advisory shown: "low", "moderate", "high" or "critical".
          "level": "low",
        },
        // What bun.lock lacks, deprecated versions and newer ones. "auto": a project with a bun.lock.
        "packages": { "enabled": "auto", "outdated": true },
        // Formatting with bun fmt, where bunfig.toml has a [fmt] table and Zed's formatter names this server.
        "format": { "enabled": "auto" },
        // The coverage actions.
        "coverage": { "enabled": "auto" },
        // Bun Shell's tokens, used once Zed's semantic_tokens setting asks for them.
        "shell": { "enabled": "auto" },
        "debugger": {
          // false turns the Bun debug adapter off: starting a Bun scenario then fails with that reason.
          "enabled": true,
        },
      },
    },
  },
}
```

A project that compiles `src/cli.ts` and `src/server.ts` with `bun build --compile` would set:

```jsonc
{ "lsp": { "bun": { "settings": { "typecheck": { "aot": ["src/cli.ts", "src/server.ts"] } } } } }
```

To turn the whole extension off in a project, or everywhere:

```jsonc
{
  "languages": {
    "TypeScript": { "language_servers": ["!bun", "..."] },
    "TSX": { "language_servers": ["!bun", "..."] },
    "JavaScript": { "language_servers": ["!bun", "..."] },
  },
}
```

## Debugging

Zed's gutter buttons and tasks use the first debugger a language names, so Bun is the debugger in a project whose `.zed/settings.json` names it, as in [Getting started](#getting-started). The gutter offers Bun debugging as long as Bun is named there, so that is also the way to turn it off; `debugger.enabled: false` makes a Bun session fail to start, with that reason.

To debug one test, put the cursor inside it, press Cmd+. and pick **debug: bun test ...**, or pick it from the test's gutter button. That entry is one of Zed's own test tasks, which the extension hands to Bun's debugger; a language server has no way to start Zed's debugger, so the extension cannot add a debug action of its own. The entries go with Zed's runnables: `"gutter": { "runnables": false }` or a language's `"tasks": { "enabled": false }` removes them, the gutter buttons included.

Scenarios of your own go in `.zed/debug.json`:

```jsonc
[
  // The open file; a test file runs under bun test.
  { "label": "Bun: this file", "adapter": "Bun", "request": "launch", "program": "$ZED_FILE" },
  // Any Bun command line: runtimeArgs with no program run as they are.
  {
    "label": "Bun: one test",
    "adapter": "Bun",
    "request": "launch",
    "runtimeArgs": ["test", "$ZED_FILE", "--test-name-pattern", "adds"],
  },
  // A process started with bun --inspect, by the url it prints.
  {
    "label": "Bun: attach",
    "adapter": "Bun",
    "request": "attach",
    "url": "ws://localhost:6499/abc",
  },
]
```

`debug_adapter_schemas/Bun.json` lists every field: `args`, `cwd`, `env`, `strictEnv`, `stopOnEntry`, `noDebug` and `watchMode` (`true` for `--watch`, `"hot"` for `--hot`).

## Network and trust

- **Downloads.** The extension downloads its bundle from this repository's GitHub releases, once for each version.
- **The npm registry.** `bun audit` sends the project's dependencies to the registry's audit service. The dependency checks ask the registry for each dependency's dist-tags and for the manifest of its installed version. They ask the registry `bunfig.toml` or `.npmrc` names, without credentials, so a registry that needs them answers nothing. They never ask about the packages of a scope with a registry of its own, nor about a dependency `bun.lock` takes from a workspace, a path, git or a URL, whatever its range in `package.json`.
- **Project code runs.** `bun lint` loads the plugins the project's configuration names, and `bun test` runs its tests. Zed starts no language server in a folder you have not trusted, so none of this happens before you do.
- **Files in the project.** The coverage actions write `lcov.info` to the project's coverage folder, as `bun test --coverage` does. Everything else the extension writes stays out of the project: the bundle and its empty `bunfig.toml` in the folder Zed gives the extension, and the test reports in the system's temporary folder.

## Known limitations

These come from Zed and cannot be changed by an extension:

- **The code action button** is drawn in the blank space at the start of the cursor's line. A line that starts in the first four columns has no room, so Zed draws it on the nearest line, within eight, that has.
- **The gutter's run and result icons**, ▷ and ⊗, belong to Zed's own test tasks, which run in a terminal and mark only the task that ran. The extension's runs show their results as marks on each failing `expect`, in the Project Diagnostics panel and in the report.
- **The report's code** sits in a `<details>` block, which Zed's Markdown preview shows open; other viewers fold it.
- **The report opens as Markdown text.** **markdown: open preview** renders it. Zed's `"markdown_preview": { "open_markdown_files_in_preview": true }` opens every Markdown file as a preview, this one included.

And from the extension itself:

- Coverage covers the files the tests load; a file no test imports is not listed.

## Troubleshooting

- **The server's log.** Run **dev: open language server logs** and choose **Bun**. Its first line says which parts are on in the project, as `bun in /path: lint on, typecheck on, ...`, and the next which watches the project's files: the editor, or Bun when the editor cannot.
- **Every message between Zed and the extension.** With `"lsp": { "bun": { "binary": { "env": { "ZED_BUN_TRACE": "/some/folder" } } } }`, the server and the debug adapter write each message they send and receive to that folder, a JSON object to a line.
- **The download failed.** The message names the release URL. Offline, the extension cannot start until it has downloaded the bundle of its version once.

## How it works

Zed loads the Rust in `src/` as WebAssembly. It downloads the bundle of `server/` and runs it with Bun twice: `lsp` for the language server and `dap` for the debug adapter, both with an empty `bunfig.toml` of their own, so a broken one in the project cannot stop them. The language server runs `bun lint`, `bun check`, `bun test`, `bun audit` and `bun fmt` in the project, which read the project's `bunfig.toml` as they always do. It asks Zed to watch the project's source and configuration files, so a change made outside Zed, a `git checkout` or an agent's edit, starts the checks again, and every tool it started stops when it does. The debug adapter is Bun's own, copied into `vendor/bun/`.

## Development

You need [Bun](https://bun.sh) and Rust with the `wasm32-wasip2` target: `mise install` brings the toolchain `mise.toml` names, or, without [mise](https://mise.jdx.dev), [rustup](https://rustup.rs) and `rustup target add wasm32-wasip2`.

```sh
bun install
bun run build                     # dist/zed-bun.js: the language server and the debug adapter
bun run check                     # build, format, lint, types and tests
bun run check:rust                # Rust formatting, tests and the WebAssembly build Zed makes
bun run playground /some/folder   # a Bun project with something for every part to find
bun run install:zed               # a release in Zed, without its registry
```

To try a change in Zed, run **zed: install dev extension** and choose this folder, then point the extension at your build in place of a release:

```jsonc
{ "lsp": { "bun": { "settings": { "server": { "path": "/path/to/zed-bun/dist/zed-bun.js" } } } } }
```

The playground's `CHECKLIST.md` walks through every part, and its `.zed/settings.json` turns on the trace. The tests start the bundle as Zed does and talk to it as Zed would: `test/lsp.test.ts` over LSP in a temporary Bun project, and `test/dap.test.ts` over DAP, stopping at a breakpoint in a script and in a test.

`bun scripts/vendor.ts bun-v<version>` replaces `vendor/bun/` with another Bun release's debug adapter.

### Releasing

1. Set the new version in `package.json`, `Cargo.toml` and `extension.toml`, which `bun run check` holds equal, and add it to `CHANGELOG.md`.
2. Push a tag `v<version>`. The release workflow checks it against the version, runs the checks and attaches `dist/zed-bun.js` to a GitHub release.
3. Update the extension in [zed-industries/extensions](https://github.com/zed-industries/extensions) to that commit and version.

## Credits

The debug adapter is Bun's, from the `bun-debug-adapter-protocol` and `bun-inspector-protocol` packages of [oven-sh/bun](https://github.com/oven-sh/bun), under Bun's licence in `vendor/bun/LICENSE.md`.

## Licence

[MIT](LICENSE).
