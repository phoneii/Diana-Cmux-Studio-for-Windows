# Attribution — @cmux-win/metadata

This package implements the cmux-win sidebar metadata providers (git
branch/status, PR status, listening ports, cwd tracking). It is new cmux-win
code (GPL-3.0-or-later), not a line-for-line port, but two files in the
session's `wmux` reference corpus were read as prior art for a couple of
narrow, specific techniques, and one Windows-only parsing detail is
deliberately **not** carried over. Per the project's third-party-notices
convention, this file records that origin even though no source lines were
copied verbatim; the repository-root `THIRD_PARTY_NOTICES.md` should gain a
short pointer here (see `WIRING.md`).

## wmux (amirlehmam) — https://github.com/amirlehmam/wmux (MIT)

- `src/main/port-scanner.ts` — informed the *shape* of `parseNetstat()` in
  `src/ports.ts` (parsing `netstat -ano` `LISTENING` lines: proto/local
  address/state/pid columns, bracketed-IPv6-safe "last colon is the port"
  rule). **Deviation:** the reference skips any port `< 1024`; this package's
  `parseNetstat` does **not** filter by port number at all — a user's dev
  server can legitimately bind a low port, upstream cmux's own
  `Sources/PortScanner.swift` has no such filter, and the port-ownership
  filter that matters here is "is this pid in the tracked process subtree",
  not the port number.
- `src/main/git-poller.ts` / `src/main/pr-poller.ts` — read for general shape
  (injectable-`execFile`-backed pollers with an `onUpdate` callback), but
  `src/git.ts` and `src/pr.ts` in this package are original implementations
  with materially different semantics (repo-root/worktree resolution via
  `git rev-parse --path-format=absolute`, per-category dirty counts via
  `status --porcelain=v1 -z` entry parsing ported in spirit from upstream
  cmux's own `Sources/GitStatusProvider.swift`, ahead/behind via
  `git rev-list --left-right --count`, and a `gh pr view --json` -based PR
  resolver with CI-check-rollup mapping that the wmux reference does not
  attempt at all). No code was copied; MIT attribution above is recorded out
  of caution because the files were consulted, not because content was
  reused.

## Upstream cmux (GPL-3.0 — same repository, pinned at `bd0b24b`)

`src/git.ts`'s `status --porcelain=v1 -z` entry-parsing loop (rename/copy
second-path consumption via `X === "R" || Y === "R" || X === "C" || Y ===
"C"`, and the untracked `"??"` / ignored `"!!"` special-cases) mirrors
`Sources/GitStatusProvider.swift`'s `parseGitStatus` / `statusUsesSecondPath`.
Because cmux and cmux-win share the GPL-3.0 license, no third-party notice is
required for this — recorded here for provenance only.

**Deliberately not ported from upstream** (see `WIRING.md` for the full
parity note): upstream's sidebar only shows a branch name + a single dirty
boolean (computed via raw git-index-file parsing, not `git status`) and never
surfaces ahead/behind counts or per-category (staged/unstaged/untracked)
counts; its PR model is a 3-state lifecycle (`open`/`merged`/`closed`, no
`draft`, no CI-check rollup) resolved via a direct GitHub REST client, not
`gh`. This package intentionally implements the richer schema requested for
cmux-win's M3 sidebar (ahead/behind, per-category dirty counts, `gh`-based PR
checks, `draft` state) rather than a strict parity port.
