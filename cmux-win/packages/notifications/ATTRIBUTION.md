# Attribution — @cmux-win/notifications

This package is a clean-room TypeScript port of cmux's **Swift** notification
state machine (the behavioral spec, pinned at upstream `bd0b24b`):

- `Sources/TerminalNotificationStore.swift` — record/coalesce/read lifecycle,
  `shouldSuppressExternalDelivery` focused-surface gate, focused-read
  indicator, `markLatestNotificationAsOldestUnread` ordering.
- `Sources/TerminalNotificationQueue.swift` — per-`(workspace, surface)` burst
  coalescing (last-write-wins for the same key).
- `Sources/TerminalNotificationPolicy.swift` — effect defaults (`markUnread`).
- `Sources/NotificationBurstCoalescer.swift` — burst debounce intent.
- `docs/notifications.md` — suppression rules, `suppressOnlyFocusedSurface`.

cmux is GPL-3.0; this port inherits the repository's GPL-3.0-or-later license.

## Adapted from wmux (MIT)

Coalescing + history-eviction mechanics are additionally informed by **wmux**
(https://github.com/openwong2kim/wmux), MIT-licensed, used as a learning
corpus for cmux-win (see the repo-level `THIRD_PARTY_NOTICES.md` and `PLAN.md`).

### Original license (wmux)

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

### Reference files

| cmux-win file (this package) | wmux reference | Notes |
| --- | --- | --- |
| `src/store.ts` (coalescing + eviction) | `src/renderer/stores/slices/notificationSlice.ts` | Per-key coalescing + read-preferring history eviction (cap). cmux-win uses per-`(workspace,surface)` replacement (cmux Queue semantics) rather than wmux's append-and-cap. |
| `src/store.ts` (suppression) | `src/renderer/hooks/useNotificationPolicy.ts` | Active-surface skip / focus gating modeled after wmux's pure policy function; cmux-win folds it into read state per cmux's Swift gate. |

The ring/flash metrics and panel/badge visuals in `apps/desktop` are ported
from cmux Swift (`Sources/Panels/Panel.swift` `FocusFlashPattern` /
`WorkspaceAttentionCoordinator`, `Sources/NotificationsPage.swift`); see the
attribution headers there.
