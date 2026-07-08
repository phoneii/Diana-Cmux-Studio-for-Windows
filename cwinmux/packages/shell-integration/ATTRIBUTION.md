# Attribution — @cmux-win/shell-integration

This package ports OSC 133 in-band shell integration code from **wmux**
(<https://github.com/openwong2kim/wmux>), used under the MIT License.

## Upstream copyright (from the wmux `LICENSE`)

```
MIT License

Copyright (c) 2025 openwong2kim
```

The full MIT license text ships with the upstream project and is reproduced in
the repository-root `THIRD_PARTY_NOTICES.md` (maintained by the orchestrator).

## Ported files

| cmux-win file | wmux source |
| --- | --- |
| `src/shell-integration.ts` | `src/daemon/shell-integration.ts` |
| `test/shell-integration.test.ts` | `src/daemon/__tests__/shellIntegration.test.ts` (adapted) |

A sibling port lives in `@cmux-win/pty`:

| cmux-win file | wmux source |
| --- | --- |
| `packages/pty/src/lib/shell-resolution.ts` | `src/shared/shellResolution.ts` |
| `packages/pty/test/shell-resolution.test.ts` | `src/shared/__tests__/shellResolution.test.ts` |

## Deviations from the reference

- **Marker env vars.** The reference used `WMUX_SHELL_INTEGRATION` /
  `WMUX_USER_ZDOTDIR`. cmux-win sets and honors **both** the native
  `CWINMUX_*` names **and** the cmux-compatible `CMUX_*` names (drop-in agent
  compatibility). Either `*_SHELL_INTEGRATION=0` opts a shell out; the zsh
  stubs read `CWINMUX_USER_ZDOTDIR` then fall back to `CMUX_USER_ZDOTDIR`.
- **User-facing identifiers.** Shell function/variable names `__wmux_*` were
  renamed to `__cwinmux_*`. Behavior is identical.
- **cmd.exe.** Made an explicit exported no-op constant (`CMD_INIT`) with a
  docstring, instead of being only an implicit "returns null" case.
- **Disk API shape.** The reference `installShellIntegration()` wrote to a
  hard-coded `~/.wmux/shell-integration` (via `getWmuxDir()` from a `config`
  module that is out of scope here). cmux-win splits this into a pure
  `materializeScripts(targetDir)` (writes versioned files, returns paths) plus
  a pure `buildSpawnInjection(shellPath, paths)`; a convenience
  `prepareSpawnInjection(shellPath, baseDir)` composes them. This keeps the
  content generators and injection builders filesystem-free and testable on
  Linux.
- **INTEGRATION_VERSION.** Reset to `1` for this fresh package (the wmux
  history had reached v5; that lineage does not carry over).
- **Comments.** The reference's Korean comments were translated to English
  (this project is English-only per PLAN.md). No behavior change.
- **Runtime test suite not ported.** `shellIntegration.runtime.test.ts`
  depends on `DaemonSessionManager` / `PromptEventLog` / `OscParser`, which are
  outside this package's scope; it will be re-created against the cmux-win PTY
  SessionHost when those consumers land.
