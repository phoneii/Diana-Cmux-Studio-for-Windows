# @cmux-win/desktop

The cmux-win Electron app — a Windows-first terminal for AI coding agents (a fork
of cmux). This is the M0 "hello-terminal" skeleton: one full-window xterm.js
pane over a `SessionHost`. It grows into the full app (sidebar, splits, palette,
agents, WSL) across later milestones — see `../../PLAN.md`.

## Layout

```
apps/desktop/
  index.html              # Vite renderer entry
  vite.config.ts          # renderer bundler (React 19)
  build.mjs               # esbuild for main + preload -> dist/{main,preload}/index.cjs
  electron-builder.yml    # packaging config (win zip + dir portable)
  tsconfig.json           # strict TS, one project for all three processes
  types/                  # ambient decls (@cmux-win/pty stub)
  src/
    main/                 # Electron main process
      index.ts            #   app boot + window + renderer load
      window.ts           #   frameless-capable BrowserWindow (hidden titlebar on win32)
      ipc.ts              #   term:* IPC wiring + ~4ms output batching
      session-host-loader.ts  # loads @cmux-win/pty, falls back to DevEchoHost
      dev-echo-host.ts    #   standalone fake shell so the app runs without a PTY backend
      shell-resolver.ts   #   trivial ShellKind -> argv (full resolver in M1)
    preload/
      index.ts            # contextBridge -> window.cwinmux (typed, minimal)
    renderer/
      main.tsx            # React root
      App.tsx             # shell: titlebar + single terminal pane
      TerminalPane.tsx    # xterm + WebGL(->canvas fallback) + fit + IPC both ways
      Titlebar.tsx        # slim custom titlebar strip (app name + pid)
      styles.css
    shared/
      ipc.ts              # channel names + payload types shared by all 3 processes
```

Terminal domain types (`SurfaceId`, `SpawnSpec`, `ShellKind`) come from the
stable contract at `../../packages/pty/src/session-host.ts`.

## Architecture notes

- **Keystroke path is thin:** `xterm.onData -> window.cwinmux.write -> IPC -> host.write`. No state store in between.
- **Output is batched:** main coalesces PTY output per surface and flushes on a ~4ms timer (one `term:data` IPC message per surface per window) — see `src/main/ipc.ts`.
- **PTY backend is pluggable:** `@cmux-win/pty` (ConPTY/posix) is loaded at runtime; if it's unavailable (parallel workstream / missing native binary) the app falls back to `DevEchoHost`, which fakes a shell so the full round trip still works.
- **Renderer is locked down:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, plus a CSP in `index.html`.

## Commands

Run from this directory (`apps/desktop`) unless noted. Install deps from the
workspace root (`../../`) with `npm install`.

| Command | What it does |
| --- | --- |
| `npm run build` | typecheck (`tsc`) + build renderer (Vite) + build main/preload (esbuild) |
| `npm run typecheck` | `tsc --noEmit` only |
| `npm run dev:renderer` | Vite dev server (renderer only) |
| `npm start` | launch Electron on the built bundle (needs a prior `npm run build`) |

From the repo root (`../../`):

| Command | What it does |
| --- | --- |
| `scripts/dev-linux.sh` | build + launch on Linux (`--no-sandbox` under containers; `xvfb-run` for headless) |
| `node scripts/build-win.mjs` | cross-build the Windows portable artifacts into `../../dist` |

## Build outputs

- `dist/renderer/` — Vite renderer bundle
- `dist/main/index.cjs` — Electron main (package.json `main`)
- `dist/preload/index.cjs` — preload
- packaged Windows artifacts land in the repo-root `../../dist` (per `electron-builder.yml`)
