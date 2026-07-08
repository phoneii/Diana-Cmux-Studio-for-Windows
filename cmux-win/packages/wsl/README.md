# @cmux-win/wsl

WSL2 integration primitives for cmux-win — the greenfield Windows differentiator
(see `../../PLAN.md`, milestone M4). Everything here is a **pure builder or
parser** plus the loopback-TCP **relay** discovery files; the app and CLI own
the actual `wsl.exe` process spawning, which keeps this package fully unit
testable on any host (no `wsl.exe` required).

## Modules

- **`output`** — `decodeWslOutput(buffer)`. `wsl.exe -l -v` / `--status` emit
  **UTF-16LE with a BOM**; this decodes it (with a heuristic for BOM-less
  UTF-16LE and a UTF-8 fallback) and normalizes newlines.
- **`distro`** — `buildListDistrosCommand()` (`wsl.exe -l -v`),
  `buildStatusCommand()` (`wsl.exe --status`), `parseDistroList()` and
  `parseDefaultDistroFromStatus()`. Parsing is **positional, not header-text
  based**, so it survives localized Windows (translated headers and even
  multi-word states like German "Wird ausgeführt"). Distro names are single
  tokens, the version is the trailing integer, and `*` marks the default.
- **`path`** — `winToWsl` / `wslToWin` / `isWindowsPath` / `isWslPath`. Handles
  drive paths (`C:\… ⇆ /mnt/c/…`, any drive), `\\wsl$\<distro>\…` and
  `\\wsl.localhost\<distro>\…` UNC roots, spaces, and mixed slashes.
- **`spawn`** — `buildWslSpawn({distro?, posixCwd?, command?})` →
  `wsl.exe -d … --cd … -- …` and `buildWslExec(distro, script)` →
  `wsl.exe -d … -- sh -c '<script>'`.
- **`install`** — command builders for installing the Linux `cmux-win` CLI bundle
  into `~/.cwinmux/bin` inside a distro (copy from `/mnt/c`, `chmod +x`,
  idempotent PATH snippet in `~/.profile` + `~/.bashrc`/`~/.zshrc` guarded by a
  marker comment, then a `--version` verify).
- **`relay`** — the WSL discovery mechanism (below).

## The relay file (WSL discovery + auth)

A WSL distro cannot connect to the Windows named pipe and has no ambient socket
path, so the app additionally listens on a **per-session loopback TCP port**
with a **generated password**, and writes two files WSL can read via `/mnt/c`:

```
%LOCALAPPDATA%\cwinmux\relay\relay.json   { v:1, tcpPort, host, passwordRef, pid, startedAt }
%LOCALAPPDATA%\cwinmux\relay\relay.pw     the raw socket password (passwordRef === "file")
```

The app exports `CMUX_SOCKET_PATH` into the WSL shell pointing at the
`/mnt/c`-translated `relay.json` path (via `WSLENV=.../up`). The in-WSL
`cmux-win` CLI notices `CMUX_SOCKET_PATH` points at a **regular file that parses
as relay JSON**, reads `tcpPort` + the sibling `relay.pw`, and connects to
`127.0.0.1:<tcpPort>` with the password — the *same* binary therefore works
inside WSL and on Windows. (`resolveRelayConnection(path)` implements the
detection.)

Splitting the password into `relay.pw` keeps it out of the (diagnostically
loggable) JSON and lets the app tighten just that file's ACL.

### Windows-ACL caveat

Files created under `/mnt/c` (the DrvFs mount) are exposed to WSL with the
invoking Windows user's permissions. The `chmod 0600` we apply is **advisory**
on DrvFs — it does not create a hard POSIX boundary the way it would on a native
ext4 filesystem. The real security boundary for the relay is therefore:

1. the control server binds **loopback only** (`127.0.0.1`), never `0.0.0.0`; and
2. every TCP connection must present the per-session **password** before any
   command is dispatched (the password is never logged).

A same-machine attacker with the user's own Windows account can already read
`%LOCALAPPDATA%`; the relay adds no new exposure beyond that, and cross-machine
access is impossible because the socket is loopback-bound.
