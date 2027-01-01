# AGENTS.md

A Zed extension for Bun: a language server (lint, type checks, tests, coverage, `bunfig.toml`, `package.json`, formatting, Bun Shell tokens) and a debug adapter, written in TypeScript and run by Bun, behind a thin Rust layer that Zed loads as WebAssembly. [README.md](README.md) says what it does and how it is configured.

## Layout

- `src/lib.rs`: the Rust Zed loads. It finds Bun, downloads the bundle of the release with the extension's version, starts the server or the adapter, and maps Zed's tasks to debug scenarios. Keep logic out of it: what does not need Zed's API belongs in `server/`.
- `server/`: `main.ts` picks the mode; `lsp/` is the language server, one file for each tool; `dap/adapter.ts` joins stdio to Bun's adapter.
- `vendor/bun/`: Bun's debug adapter, copied by `scripts/vendor.ts bun-v<version>` and never edited by hand. A change to it is a patch in that script, an exact text it replaces, listed with its reason in `vendor/bun/VENDOR.md`. The copy is put together beside `vendor/bun` and replaces it only once whole.
- `dist/zed-bun.js`: the bundle, built by `bun run build` and not committed; the release workflow attaches it to each release. `scripts/build.ts` writes the licence of every package in it at its end, as it is the only file an install downloads, and fails for a package with none. The start stays `// @bun`, which tells Bun the file is built.
- `debug_adapter_schemas/Bun.json`: the launch and attach fields Zed offers.
- `scripts/`: the vendoring; the version check (`bun scripts/check-versions.ts`, or with a tag as `v0.1.0`), which holds the three versions and a release's tag equal; the playground (`bun scripts/playground.ts <folder>`), a Bun project with something for every part of the extension, settings that run the local bundle unless `--release` is given, and a `CHECKLIST.md` to try it in Zed; and the install (`bun run install:zed`, or with a tag as `v0.1.0`), which puts a release in Zed without its registry.

## How it works

What a change must keep and the code does not show.

### Both modes

- `server/wire.ts` joins the chunks of a message only once its body is complete, since Zed sends the whole of a file with every change.
- LSP, `bun lint`, `bun check` and `bun fmt` all count UTF-16 units, so no offset is ever converted.
- Both run with `--no-env-file`. Bun loads the project's `.env` files into itself, every tool inherits them, and a variable that is set wins over a file, so a test would get the values of `.env.development` over those of `.env.test`.

### Running Bun's tools

- Every tool runs through the runner of `server/lsp/run.ts`, on the Bun that runs the server, the one Zed was pointed at. A child outlives the process that started it, so the runner stops every one on `shutdown`, `exit`, a closed stdin and SIGTERM, and starts none after. One that cannot start, as its folder was renamed or an upgrade removed the Bun it runs on, is an outcome with `NOT_STARTED` and a reason, never a throw, which would end the server.
- Test and coverage runs report in files, so only the first and last parts of each output stream are kept, up to `OUTPUT_LIMIT`. Drain both pipes to the end so the child can finish. Even an empty subarray keeps the chunk it came from alive. Decode uncut output in one piece as the split can fall inside a UTF-8 character. What is parsed (`bun check`, `bun lint`, `bun audit`) is read whole.
- An older Bun can run a project script in place of a missing tool. Probe the tools once from a temporary folder with an empty `package.json`, which stops Bun looking for scripts in a parent folder. Requests wait for the probes, even if a setting first turns a tool on outside a Bun project. Rule help needs `bun lint` too.
- Bun 1.4.3 has `bun check` but lacks `--no-script`. Start it in the same temporary folder with `--cwd` pointing at the project. Bun resolves the command before changing directory, so the type checker sees the project and its `check` script cannot run.
- A Bun project has a lockfile, a `bunfig.toml` or a `packageManager` naming Bun. A `bunfig.toml` that does not parse still counts when it has the table, so the tool runs and reports the error rather than going quiet.

### Diagnostics

- A `publishDiagnostics` replaces everything said of a file before, so `diagnostics.ts` publishes the union of what every tool found there, and only when it changes.
- A tool that cannot run marks the place it names on every run, as the place moves with each edit, and shows its message once, until it runs again.
- The tools read files on disk, so a change from anywhere counts. Zed watches the `WATCHED_FILES` patterns when it supports dynamic registration; otherwise Bun's `fs.watch` does, folder by folder on Linux, `node_modules` included. A project file reloads the project, which can turn a feature on, and a new `bun.lock` makes the audit run again.
- Zed sends `didSave` for every language it starts the server for, Markdown included, and sends the same settings again: both are filtered. A change of settings sends a semantic tokens refresh, as Zed asks for tokens only when a file changes.
- Zed's Project Diagnostics panel lists errors and warnings, not information. The audit and the package checks run as the project opens, and an install problem is a warning, so the panel lists them; a newer version is information, shown in `package.json` only.
- Zed leaves the files git ignores out of that panel as it opens, and asks for no semantic tokens of one until it is edited, so a whole project in an ignored folder looks broken. The server is not told when the panel opens, and a semantic tokens refresh follows the same rule, so it cannot make up for either. The playground is therefore a git repository of its own, where the rules of the one around it stop.
- Zed's TypeScript server reports the open files, so their `bun check` errors are withdrawn `LEAVE_DELAY` after a file opens. Zed's diagnostics tab opens a file to show it and closes it once nothing is left to show, which would loop: a file closed within `CLOSED_BY_VIEW` of the withdrawal keeps its errors (`keptShown`) until it is edited or has none left.
- `bun check` runs with `--all`, as identical errors are grouped past 50 otherwise, and drops the problems of dependencies. `--aot` runs after it, never alongside: its type errors repeat the check's and are dropped, its own are numbered from TS100000, and open files keep them, as the TypeScript server knows nothing of `bun compile`.
- `bun lint` prints its JSON report whatever its exit code; anything else is a failure to run. A broken `bunfig.toml` fails every run, so it is shown once, where the tool points; with no source file open, a lint of nothing checks it. The rule list comes from the temporary folder, away from the project's `bunfig.toml`. Zed opens many files at once to show its diagnostics, so at most `LINT_CONCURRENCY` lints run together.

### Editing

- Zed marks the line of the cursor wherever an action is offered, so each action is offered only where it belongs.
- A selection may cover hundreds of lint problems. Reuse the range that matched each problem so building its diagnostic does not scan the file again.
- The fix-all asked for alone, as `code_actions_on_format` asks, fixes the latest text; beside a fixable problem it fixes the text of the last lint, once for each version. It is withdrawn when the text changed while `bun lint` ran, and its edit names that version when Zed supports `documentChanges`. The fix that applies suggestions is never offered on save: a suggestion can change what the code does.
- A disable comment is offered only where `Bun.Transpiler` prints the same program with it as without: in JSX text, `// ...` would be shown on the page and turn nothing off. The transpiler would run the project's macros, so they are off, and `macro` is misspelt in the text it reads so that a file with macros still parses.
- Zed asks only the first server that offers formatting, so one that offers it and answers nothing stops every other formatter. The formatter is registered while the project has `[fmt]` and withdrawn after, except for a client without dynamic registration.
- Formatting is one edit of the whole document, which Zed diffs, so the cursor and the folds outside what changed stay where they were.
- `bunfig.toml` completion filters by what was typed, `@` and `/` included, which Zed's own filter leaves out, and answers as incomplete so that Zed asks again. `bunfig.ts` reads just enough TOML, and `code.ts`, for `shell.ts` and `tests.ts`, just enough JavaScript, to skip values, strings, comments and regular expressions; they stop at what they cannot read.

### Tests and coverage

- `bun test -t` matches a test's whole name, its describe blocks' and its own joined by spaces, so a block's tests are those whose name starts with the block's and a space; `test.each` formats its names and is left out. A run of some tests answers for those alone. Only a failure interrupts with a message.
- Bun reads the `bunfig.toml` of the folder it starts in alone, so a test file runs from the nearest folder with a `[test]` table. The paths in its results, and its `coverageDir`, are relative to that folder.
- Each test file has one report, so a tab showing it reloads with each run; reports older than `REPORT_AGE` are removed. The temporary folder can be shared with other users, so the reports' folder is used only when it is the user's own and closed to others. The link to a failure is a path with its line and column, as Zed's preview opens a `file://` link at the top of the file.
- The project's `[test] coverageDir` wins over `--coverage-dir`, so a run cannot write elsewhere: the last `lcov.info` is set aside first, so that it is never read as the new run's.

### Packages and the audit

- The registry's answers are kept for `AUDIT_INTERVAL` by registry and `package@version`, only for what `bun.lock` still has, and one asked for already is not asked again. A check a newer one overtook publishes nothing. `bun.lock` alone says what the install lacks, so that is published first.
- The dependency checks never send the name of a private package to a public registry; `bun audit` sends what it does in a terminal. `registry.ts` reads the registry from every place Bun does, in its order, and a scope with a registry in any of them is private. A package is asked for only when `bun.lock` gives its tarball the origin of that registry, or `""`, which is npm's. A registry that cannot be read is none, not npm.
- `overrides` decide a version whatever the range says, and `bun install` leaves optional peers out, so neither is a warning.
- `bun.lock` keys a nested package by the names on its path, as `mkdirp/minimist`, a scoped name counting as one. An advisory counts where the installed version is in its `vulnerable_versions`; a prerelease, or an advisory with no range, cannot be ruled out.

### The debugger

- `server/dap/adapter.ts` fits Zed's requests to Bun's adapter. It tells the adapter that Zed sends `configurationDone`, or the program would start at `initialize` and run past every breakpoint; a launch with no runtime runs the Bun that runs the adapter; one with `runtimeArgs` and no program runs them as they are; and a test run gets no timeout, so a breakpoint does not fail it.

### `src/lib.rs`

- The bundle downloads to a `.part` file and takes its name once whole, as Zed writes a download straight into the file it names. Use the full tag in the cache name so an older file named with the bare version cannot be reused. Remove older bundles and parts after a successful download.
- A task becomes a debug scenario only when it runs Bun alone: a bare `bun`, the one Zed found; a path to it, Windows' included; or the variable through which Zed's `package.json` tasks name their runner, with no shell syntax in the arguments. Zed quotes some arguments for the shell a task runs in, and the debugger runs none, so they are unquoted. The scenario launches the task directly, with no build step for `run_dap_locator`.
- With `lsp.bun.binary.path` set, Zed starts that program without asking the extension. The Bun to run is `lsp.bun.settings.runtime.path` instead, and a local bundle is `binary.path` with `binary.arguments`; `dap.Bun.binary` names one for the adapter.

### Installing without the registry

- `scripts/install.ts` builds the WebAssembly from the release's tag, never the working tree, so that it matches the bundle the extension downloads, and only for a release that has the bundle. It puts it in Zed's `installed` folder as a folder, as a link there is a dev extension, which Zed builds again from its source. Zed's packager adds a `[lib]` table to `extension.toml`, with the version of the extension API, and the copy has it too. An extension in no registry is never updated, so each release is installed again.

### The tests

- The end-to-end tests run the built bundle as `src/lib.rs` does, copied away from `node_modules` so that a dependency it left out fails as it would in Zed, with Bun kept off the fixture's `bunfig.toml`, and with a home folder of their own, so that no `.npmrc` or registry of the machine reaches them. `test/server.test.ts` runs the server in the test's own process, so that the test decides when each message arrives and can shorten `LEAVE_DELAY`.

## Rules

- `bun run check` passes before a change is done; after a change to `src/lib.rs`, `bun run check:rust` too. Where the session says that the `bun@lanx` plugin runs `bun run check`, leave it and `bun run fix` to the plugin, and run them yourself only before a commit.
- `package.json`, `Cargo.toml` and `extension.toml` carry one version, which `bun run check` holds equal. The extension downloads the release tagged with it. Both workflows build with the stable Bun in `packageManager`, which Renovate moves with `@types/bun`.
- The compatibility jobs run that build on earlier stable releases down to Bun 1.3.13, the first with the debugger's `ws+unix` support. Use `bun test --config=/dev/null` there because Bun 1.3 cannot parse the nested import groups in this repository's `bunfig.toml`. The tests expect the tools each release shipped, independently of the server's probes.
- Renovate (`renovate.json`) opens its pull requests each morning between 04:00 and 10:00, for releases at least 3 days old, as `bunfig.toml`'s `minimumReleaseAge` asks of `bun add`. It merges npm's minor and patch updates, in one pull request, once the check workflow passes; an action and a crate are merged by hand, and a major, or a minor of `zed_extension_api`, which raises the oldest Zed the extension runs in, waits for its box in the Dependency Dashboard. It leaves `vendor/` alone, which only `scripts/vendor.ts` changes.
- stdout is the protocol in both modes: write logs to stderr or `window/logMessage`, never `console.log` to stdout. `server/quiet-console.ts` sends the console to stderr and stays the first import of `server/main.ts`, ahead of the vendored adapter, which logs as it develops.
- A setting is read in `server/lsp/settings.ts`, with its default, and documented in the README's settings block; only `debugger.enabled` and `runtime.path` are read in Rust.
- Outside a Bun project the server stays idle: no process, no watcher. Each code action is offered only where it applies.
- Bun runs everything; there is no Node. The code has no comments: what a change must keep and the code does not show goes in How it works. Prose is British English, without contractions.
- A blank line goes around every block (`if`, `for`, `try`, `switch`, `match`, a function) and every statement over several lines, between a declaration and a statement that is not one, and before `return`, `continue`, `break`, `throw` and a Rust tail expression, unless it opens its block. `bun fmt` keeps these lines but does not add them. Fixed text over several lines is one template literal, not an array of lines joined.
- An end-to-end test drives the built bundle as Zed would; add one for each new request or command.
