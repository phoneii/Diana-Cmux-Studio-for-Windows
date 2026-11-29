# ADR-0001: Base DIANA on cmux-win

Status: Accepted conditionally on 2026-11-24.

## Context

DIANA must be a Windows terminal-first workspace where Claude Code, Codex and Hermes retain their native CLI loops and remain visible/takeover-capable. The smallest solution must reuse an existing cmux Windows fork.

## Options

1. Original cmux: rejected as the application base because its GUI is Swift/AppKit/macOS. Its contracts remain the behavioral reference.
2. cmux-for-windows: viable native fallback with WinUI 3, Rust, Ghostty and ConPTY. It has a stronger Windows CI story and lower overhead potential, but the local machine lacks its toolchain and DIANA would have to add most WSL/Hermes/orchestration surfaces.
3. cmux-win: selected because its existing Windows code already covers most required terminal, WSL, control, hook, notification and persistence behavior and successfully compiles on this host after dependency ordering.
4. New terminal application: rejected; it duplicates solved terminal and workspace work.

## Decision

Fork `hiesem/cmux-win` branch `cmux-win-main`. Treat the `cmux-win/` subtree as the application and upstream root as read-only behavioral reference. DIANA-specific capability lives in adapters/services/plugins at the edge; do not replace `node-pty`, xterm.js, native agent CLIs or the control protocol.

The choice is conditional. Before feature work expands, the baseline must have deterministic builds, a green platform-aware Windows unit gate and a packaged GUI smoke test. If six-terminal measurements fail responsiveness or memory gates after focused profiling, reassess the native WinUI fork rather than rewriting the terminal engine.

The first packaged baseline completed those functional gates. Six idle terminals used 995.6 MiB versus 626.4 MiB for Windows Terminal and took 3.77 s versus 1.74 s to reach six terminal processes. Keep cmux-win for the pilot because native Claude/Codex/Hermes TUIs work, but retain the WinUI fallback and require another profiling decision before broad rollout.

## Consequences

- Fastest route to a functional pilot and Hermes visibility.
- Electron/xterm overhead must be measured on 13.9 GB RAM.
- GPL-3.0-or-later applies; distribution requires complete license/notice compliance and legal review.
- Upstream synchronization will be selective, not an automatic merge.
- The existing Hermes `diana.cmd` alias prevents use of bare `diana` as a CLI name without a separately approved migration.
- Existing Windows test defects become DIANA's first engineering gate, not deferred debt.

