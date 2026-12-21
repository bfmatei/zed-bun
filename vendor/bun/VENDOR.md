# Vendored from Bun

The `bun-debug-adapter-protocol` and `bun-inspector-protocol` packages of [oven-sh/bun](https://github.com/oven-sh/bun) at `bun-v1.5.0`, under Bun's licence in `LICENSE.md`. Neither package is published, so they are copied here.

The local changes are the `@ts-nocheck` line at the top of each TypeScript file and these patches, which `scripts/vendor.ts` makes:

- Send `Ref-Event-Loop: 0` once. Before Bun 1.4.4, setting it again in `finishRequest` sends `0, 0` and the debugger keeps the program alive after it finishes.
- Completions in the debug console let go of the objects they read, which the adapter and Bun otherwise keep for the whole session.
- What the debug console, watch expressions and hovers evaluate while the program is paused is let go of when it resumes; the adapter forgets it, and Bun otherwise keeps it for the whole session.

To move to another release, run `bun scripts/vendor.ts bun-v<version>`, then `bun run build` and `bun run check`.
