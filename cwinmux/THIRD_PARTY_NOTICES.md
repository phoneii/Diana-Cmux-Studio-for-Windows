# Third-party notices

cmux-win is a fork of [cmux](https://github.com/manaflow-ai/cmux) (GPL-3.0-or-later).
The cmux-win additions in this directory are licensed GPL-3.0-or-later.

Portions of cmux-win are adapted from the following MIT-licensed projects.
Each adapted file carries a header comment naming its origin. MIT code
incorporated here is redistributed under GPL-3.0-or-later as permitted by
the MIT license; original copyright notices are preserved below.

## wmux (amirlehmam)

- Source: https://github.com/amirlehmam/wmux (MIT)
- Adapted: ConPTY PTY management patterns (`src/main/pty-manager.ts`) —
  useConptyDll fallback, in-process DA1 reply, chunked serial writes,
  taskkill tree reaping, WSLENV propagation. See `packages/pty/`
  (`src/in-process-session-host.ts`, `src/lib/{chunker,da1,resize-guard,wslenv,args}.ts`).

```
MIT License

Copyright (c) 2025-2026 Amir Lehmam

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
```

## wmux (openwong2kim)

- Source: https://github.com/openwong2kim/wmux (MIT)
- Adapted so far (see per-package ATTRIBUTION.md files for details):
  - OSC 133 shell integration (`src/daemon/shell-integration.ts`) →
    `packages/shell-integration/`
  - MS-Store shell alias resolution (`src/shared/shellResolution.ts`) →
    `packages/pty/src/lib/shell-resolution.ts`
  - OSC 9/777/99 notification parsing, OSC 133 prompt-event log, title
    sanitization (`src/main/pty/OscParser.ts`, `oscNotification.ts`,
    `PromptEventLog.ts`, `titleDetect.ts`) → `packages/osc/`
  - Atomic state persistence + bounded scrollback ring
    (`src/daemon/StateWriter.ts`, `RingBuffer.ts`) → `packages/session-store/`
- Planned per PLAN.md: agent detection patterns. This list is kept current
  as ports land.

```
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
```
