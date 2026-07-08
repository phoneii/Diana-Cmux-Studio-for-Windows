# Attribution — @cmux-win/osc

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
| `src/osc-parser.ts` | `src/main/pty/OscParser.ts` | Faithful port; cmux-win adds cross-chunk ESC-pair handling (`pendingEsc`) so `ESC ]` / `ESC \` split across PTY chunks still parse, plus `reset()`. |
| `src/notification.ts` | `src/main/pty/oscNotification.ts` | Faithful port (OSC 9 ConEmu disambiguation, OSC 777 notify, OSC 99 kitty multi-chunk assembly with MAX_PENDING_IDS / MAX_PENDING_CHARS bounds); size-cap constants exported. |
| `src/prompt-event-log.ts` | `src/daemon/PromptEventLog.ts` | Faithful port (OSC 133 payload parsing + bounded FIFO prompt/command event log). |
| `src/title.ts` | `src/main/pty/titleDetect.ts` | Faithful port (OSC 0/2 title sanitizer). |
| `src/event-parser.ts` | Routing modeled on `src/daemon/DaemonPTYBridge.ts` / `src/main/pty/PTYBridge.ts` OSC dispatch | New cmux-win composition: typed-event API over the ported parsers. |
| `test/osc-parser.test.ts` | `src/main/pty/__tests__/OscParser.test.ts` | Ported suite + cmux-win cross-chunk ESC-pair tests. |
| `test/notification.test.ts` | `src/main/pty/__tests__/oscNotification.test.ts` | Ported suite. |
| `test/prompt-event-log.test.ts` | `src/daemon/__tests__/PromptEventLog.test.ts` | Ported suite + capacity-validation test. |
| `test/title.test.ts` | `src/main/pty/__tests__/titleDetect.test.ts` | Ported suite. |
| `test/event-parser.test.ts` | — | New cmux-win tests (chunk-split loops, hostile input, ConEmu false positives). |

Each ported source/test file carries an attribution header referencing this
file. This package as a whole is distributed under the repository's
GPL-3.0-or-later license; the MIT notice above applies to the adapted
portions as required by the MIT license.
