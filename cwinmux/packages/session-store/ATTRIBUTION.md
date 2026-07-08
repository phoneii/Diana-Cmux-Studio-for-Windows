# Attribution — @cmux-win/session-store

Portions of this package are adapted from **wmux**
(https://github.com/openwong2kim/wmux), an independent MIT-licensed Windows
reimplementation of cmux used as a learning corpus for cmux-win (see the
repo-level `THIRD_PARTY_NOTICES.md` and `PLAN.md`).

## Original license (wmux)

MIT License

Copyright (c) 2025 openwong2kim

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Ported files

| cmux-win file (this package) | wmux original | Notes |
| --- | --- | --- |
| `src/state-writer.ts` | `src/daemon/StateWriter.ts` + `src/daemon/util/atomicWrite/{core,quarantine}.ts` | Ported patterns: atomic tmp+fsync+rename write, debounced coalescing save, sync flush for process-exit, corruption quarantine on load. cmux-win additions: generic payload type, versioned `{version,savedAt,payload}` envelope, max-latency debounce cap, lazy migration hook, `onBeforeWrite` hook. |
| `src/ring-buffer.ts` | `src/daemon/RingBuffer.ts` | Faithful port: on-demand-growing byte-bounded ring, wrap/eviction, atomic disk dump (tmp+rename), stale-tmp cleanup. cmux-win additions: string `append`/`snapshot`/`fromSnapshot` helpers; dump uses the shared atomic writer from `state-writer.ts`. |
| `test/state-writer.test.ts` | `src/daemon/__tests__/StateWriter.test.ts` + `dumpToFile.atomic.test.ts` | Ported atomicity/debounce/corruption suites, adapted to the generic envelope + fake timers. |
| `test/ring-buffer.test.ts` | `src/daemon/__tests__/RingBuffer.test.ts` | Ported bounds/eviction/round-trip suite. |

New cmux-win modules (not ported), structurally mirroring the app store
(`apps/desktop/src/renderer/store/{tree,workspaceStore}.ts`) — no app imports:

| cmux-win file | Purpose |
| --- | --- |
| `src/session-schema.ts` | `SessionSnapshot` types + `validateSession()` guard. |
| `src/session-store.ts` | Facade: debounced snapshot save, per-surface scrollback sidecars, crash-marker lock, prune. |
| `test/session-schema.test.ts`, `test/session-store.test.ts` | New cmux-win tests. |

Each ported source/test file carries an attribution header referencing this
file. This package as a whole is distributed under the repository's
GPL-3.0-or-later license; the MIT notice above applies to the adapted
portions as required by the MIT license.
