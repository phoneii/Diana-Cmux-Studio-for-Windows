# apps/desktop third-party attribution

Files in `apps/desktop` adapted from MIT-licensed sources. cmux-win is
GPL-3.0-or-later; MIT permits relicensing under the GPL, and the original
copyright + license notice is preserved here per the MIT terms.

This file is scoped to `apps/desktop`. It is deliberately separate from the
repo-level `THIRD_PARTY_NOTICES.md` (do not edit that file for these entries).

## `src/main/panels/cdp-proxy.ts`

Ported from **amirlehmam/wmux**, `src/main/cdp-proxy.ts` (MIT).

Carried over from the original:

- The loopback HTTP discovery endpoints (`/json/version`, `/json/list`,
  `/json/protocol`) and their response shapes.
- The DNS-rebinding and Origin guards `isAllowedCdpHost` and
  `isAllowedCdpOrigin` (verbatim), which mirror Chrome's own
  remote-debugging policy so the CDP surface cannot be driven from a web
  origin.
- The passive proxy model: forward `webContents.debugger` messages to the
  socket and relay incoming CDP commands via `debugger.sendCommand`.

Adapted for cmux-win:

- Removed the `ws` dependency in favor of a small self-contained RFC 6455
  text-frame server (no new native/runtime dependency).
- The debug target webContents is resolved through a callback (the active
  browser pane) instead of a mutable id setter.
- Kept the security posture explicit and opt-in: enabled only when
  `CWINMUX_CDP_PROXY=1`, bound to `127.0.0.1` only.

Original copyright: © the wmux (amirlehmam) authors, MIT License.
