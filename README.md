# Bun for Zed

Run and debug Bun tests in [Zed](https://zed.dev), see failures beside the code and check types across the project. The extension works alongside Zed's TypeScript server and adds lint fixes, formatting, coverage reports and dependency checks.

Use Bun 1.5.0 or later for every feature. [Earlier stable releases](#requirements) work with the tools they include. See [Installation](#installation) and [Getting started](#getting-started) to set up a project.

![Zed's Project Diagnostics with a bun audit advisory, a bun check --aot warning, lint problems and a type error, from files that are not open](docs/screenshots/project-diagnostics.png)

## Features

### Problems, before you run anything

- **Type errors in every file.** `bun check` runs when the project opens and again whenever a source file changes on disk, from Zed, git or an agent. The Project Diagnostics panel lists what the type check would fail on. Open files are left to Zed's TypeScript server, so nothing shows twice.
- **Lint as you type.** `bun lint` reads the unsaved text of an open file, and the whole project for the files that are not open.
- **Fixes.** Each lint problem offers its fix, its suggestions, and a comment that turns the rule off for that line. **Fix all auto-fixable bun lint problems** applies every fix, on save too if you ask for it. **Fix all bun lint problems, suggestions included** also applies the changes bun lint only suggests, as `==` to `===`, and is never applied on save.
- **What `bun compile` would report.** With the entry points you compile named in `typecheck.aot`, `bun check --aot` marks what the compile could not resolve ahead of time, an import path or a regular expression built at run time, in the project's own files.

![The code actions on a bun lint problem: its suggestion, a comment that turns the rule off for the line, and the two fix-all actions](docs/screenshots/lint-actions.png)

### Tests

- **Run a test, a describe block or a file** from the code actions inside it. Each failing `expect` is marked with its message, in the file and in the Project Diagnostics panel. A run of some tests leaves the others' results as they were. In a workspace, a file runs from the nearest folder whose `bunfig.toml` has a `[test]` table, so that its `preload` and other settings apply, and from the project's root when there is none.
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

Every part turns itself on where it fits, as `"auto"` in the settings. Outside a Bun project the server waits idle: it runs no tool and watches no file. A Bun project is one with a `bun.lock`, a `bun.lockb`, a `bunfig.toml` or a `packageManager` naming Bun.

## Requirements

- **Zed 0.205 or later**, for version 0.7.0 of the extension API. The Bun Shell colours need a Zed with the `semantic_tokens` setting.
- **Bun 1.3.13 or later**, on the `PATH` of your login shell or named in `lsp.bun.settings.runtime.path`.
- **Zed's TOML extension** for anything in `bunfig.toml`: Zed has no TOML language without it, so it starts no server for the file.
- **A text `bun.lock`** for the audit and the dependency checks. A binary `bun.lockb` is not read.
- **macOS or Linux.** The tests run on Linux for every change, and the extension is developed on macOS. Windows has not been tried.

| First stable Bun | Features added                                                                         |
| ---------------- | -------------------------------------------------------------------------------------- |
| 1.3.13           | Tests and reports, coverage, debugging, dependency checks, audit and Bun Shell colours |
| 1.4.0            | Failure messages and the exact failing assertion in test reports and diagnostics       |
| 1.4.3            | Project type checks with `bun check`                                                   |
| 1.4.4            | File and selection formatting with `bun fmt`                                           |
| 1.5.0            | `bun lint`, its fixes and `bunfig.toml` rule help, and `bun check --aot`               |

On Bun 1.3, failures point to the test declaration. If a project asks for a tool its Bun lacks, the extension warns once and keeps the other features running. A project script named `check`, `fmt` or `lint` never stands in for a missing tool.

## Installation

Open Zed's extensions page with **zed: extensions**, search for **Bun** and choose **Install**. On first use the extension downloads its language server and debug adapter, one JavaScript file, and keeps it.

Until the extension is listed there, or to try a version before it is, install a [published release](https://github.com/bfmatei/zed-bun/releases) on macOS. Install the Rust toolchain in [Development](#development), then run these commands from a clone of this repository. Replace `vX.Y.Z` with a tag that has a `zed-bun.js` asset.

```sh
git fetch --tags
bun run install:zed vX.Y.Z
```

The installer builds the extension from that tag. Zed does not update an extension installed this way, so run the installer again for each release. You can uninstall it from Zed's extensions page. To run the current source, follow [Development](#development).

## Getting started

Open the root of a Bun project. Put the cursor inside a test, press Cmd+. (Ctrl+. on Linux) and choose **Run this test**. Choose **Open the test report** from the same menu to see the result.

On Bun 1.5.0 or later, add these tables to the project's `bunfig.toml` if they are missing. The extension detects them to turn on linting and offer Bun as a formatter. Project type checks also need a `tsconfig.json`.

```toml
[lint]

[fmt]
```

Add these settings to the project's `.zed/settings.json` to use Bun as its formatter and debugger, colour Bun Shell and apply safe lint fixes on save.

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
      "settings": {
        // The Bun that runs the server and the debugger, and the tools they start, as an absolute
        // path. Without it, the first bun on the PATH of the project's shell.
        // "runtime": { "path": "/opt/homebrew/bin/bun" },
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

Leave `lsp.bun.binary.path` out: with it, Zed starts that program as the language server in place of the extension's own command. Only [Development](#development) needs it.

A project that compiles `src/cli.ts` and `src/server.ts` with `bun compile` would set:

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
- **The npm registry.** `bun audit` sends the names and versions of the packages in `bun.lock` to the registry's audit service, and those of a scope with a registry of its own to that registry, as it does in a terminal. The dependency checks ask for each dependency's dist-tags and for the manifest of its installed version. They ask the registry that `bun install` uses, by the same `.npmrc`, `bunfig.toml` and environment variables, yours as well as the project's, and send no credentials, so a registry that needs them answers nothing. They never ask about the packages of a scope with a registry of its own, nor about a dependency that `bun.lock` takes from another registry, a workspace, a path, git or a URL, whatever its range in `package.json`.
- **Project code runs.** `bun lint` loads the plugins the project's configuration names, and `bun test` runs its tests. Zed starts no language server in a folder you have not trusted, so none of this happens before you do.
- **Files.** The coverage actions write `lcov.info` to the project's coverage folder, as `bun test --coverage` does. Zed gives the extension a folder for the bundle and its empty `bunfig.toml`. Test reports, and the empty `package.json` used to detect Bun's tools, go in folders of the system's temporary one that only you can read.

## Known limitations

These come from Zed and cannot be changed by an extension:

- **The code action button** is drawn in the blank space at the start of the cursor's line. A line that starts in the first four columns has no room, so Zed draws it on the nearest line, within eight, that has.
- **The gutter's run and result icons**, ▷ and ⊗, belong to Zed's own test tasks, which run in a terminal and mark only the task that ran. The extension's runs show their results as marks on each failing `expect`, in the Project Diagnostics panel and in the report.
- **Files that git ignores**, or a whole project in a folder it ignores, stay out of the Project Diagnostics panel until you open them, and get their Bun Shell colours only once you edit them. A project with a `.git` of its own does not follow the rules of a repository around it.
- **The report's code** sits in a `<details>` block, which Zed's Markdown preview shows open; other viewers fold it.
- **The report opens as Markdown text.** **markdown: open preview** renders it. Zed's `"markdown_preview": { "open_markdown_files_in_preview": true }` opens every Markdown file as a preview, this one included.

And from the extension itself:

- Coverage covers the files the tests load; a file no test imports is not listed.

## Troubleshooting

- **The server's log.** Run **dev: open language server logs** and choose **Bun**. Its first line says which parts are on in the project, as `bun in /path: lint on, typecheck on, ...`, and the next which watches the project's files: the editor, or Bun when the editor cannot.
- **Every message between Zed and the extension.** With `"lsp": { "bun": { "binary": { "env": { "ZED_BUN_TRACE": "/some/folder" } } } }`, the server and the debug adapter write each message they send and receive to that folder, a JSON object to a line. Traces can contain source code and debugger values. Review them before sharing and turn tracing off when finished.
- **The download failed.** Check the release URL in the message for a `zed-bun.js` asset. For an unreleased version or an offline build, point Zed at the [local bundle](#development).

## How it works

Zed loads the Rust in `src/` as WebAssembly. It downloads the bundle of `server/` and runs it with Bun twice: `lsp` for the language server and `dap` for the debug adapter, both with an empty `bunfig.toml` of their own, so a broken one in the project cannot stop them, and without the project's `.env` files, so that each command loads its own, as `bun test` loads `.env.test`. The language server runs `bun lint`, `bun check`, `bun test`, `bun audit` and `bun fmt` in the project, which read the project's `bunfig.toml` as they always do. It asks Zed to watch the project's source and configuration files, so a change made outside Zed, a `git checkout` or an agent's edit, starts the checks again, and every tool it started stops when it does. The debug adapter is Bun's own, copied into `vendor/bun/`.

## Development

Use the [Bun](https://bun.sh) release named in `package.json` for development. The checks need Bun 1.5.0 or later. For Rust and the `wasm32-wasip2` target, run `mise install` or use [rustup](https://rustup.rs) and `rustup target add wasm32-wasip2`.

```sh
bun install --frozen-lockfile
bun run build                     # dist/zed-bun.js: the language server and the debug adapter
bun run check                     # build, format, lint, types and tests
bun run check:rust                # Rust formatting, tests and the WebAssembly build Zed makes
bun run playground /some/folder   # use a new folder for the sample project
```

Run **zed: install dev extension** and select the root of this repository, which takes the place of an installed copy. Then open the playground in Zed, trust it and follow its `CHECKLIST.md`. The playground is a git repository of its own, so it can sit in an ignored folder such as `dist/`. Its `.zed/settings.json` runs the bundle you just built, for the language server and the debugger, and turns on tracing in `.trace/`. With `--release` after the folder, the playground leaves the bundle to the extension, which downloads the one of its release.

To run your own bundle in another project, add this to its `.zed/settings.json`, with the paths on your machine:

```jsonc
{
  "lsp": {
    "bun": {
      "binary": {
        "path": "/opt/homebrew/bin/bun",
        "arguments": [
          "--no-env-file",
          "--config=/dev/null",
          "/path/to/zed-bun/dist/zed-bun.js",
          "lsp",
        ],
      },
    },
  },
  "dap": { "Bun": { "binary": "/path/to/zed-bun/dist/zed-bun.js" } },
}
```

The automated tests start the bundle as Zed does. `test/lsp.test.ts` talks to the language server in a temporary Bun project. `test/dap.test.ts` stops at a breakpoint in a script and in a test.

To try an older runtime, build with the development Bun first, then run `/path/to/older/bun test --config=/dev/null` on macOS or Linux. This leaves the repository's formatter and lint settings out of the test runner. Each project under test still uses its own `bunfig.toml`.

`bun scripts/vendor.ts bun-v<version>` replaces `vendor/bun/` with another Bun release's debug adapter.

### Releasing

1. Set the version in `package.json`, `Cargo.toml` and `extension.toml`, and update `CHANGELOG.md`. Run `bun run check` and `bun run check:rust`. Include the updated `Cargo.lock` in the commit.
2. Test that exact commit in Zed as a dev extension using the playground above.
3. Push the tag `v<version>` at the tested commit. Wait for the release workflow and verify that the GitHub release includes `zed-bun.js`.
4. Test the release in a playground made with `--release`. Once a version is in Zed's registry, a fix needs a new one: Zed keeps the bundle it downloaded for a version.
5. Follow [Zed's contribution guidelines](https://github.com/zed-industries/extensions/blob/main/CONTRIBUTING.md) to submit the tested commit and version to the registry.

## Credits

The debug adapter is Bun's, from the `bun-debug-adapter-protocol` and `bun-inspector-protocol` packages of [oven-sh/bun](https://github.com/oven-sh/bun), under Bun's licence in `vendor/bun/LICENSE.md`. It reads source maps with [source-map-js](https://github.com/7rulnik/source-map-js), under the BSD 3-Clause licence. The end of `zed-bun.js` holds the licences of everything in it.

## Licence

[MIT](LICENSE).
