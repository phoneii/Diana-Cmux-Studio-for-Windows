# cmux control-socket wire protocol — reverse-engineering notes

Source of truth: the upstream cmux Swift sources pinned at `bd0b24b`, read-only in
this repo. Where docs and Swift disagree, **Swift wins**. Citations are
`path:line` into the upstream checkout (repo root `/workspace/cwinmux`, i.e. one
level above this `cwinmux/` workspace).

This package (`@cmux-win/control-protocol`) reimplements that wire contract in
TypeScript for the Windows fork. Everything below is what the reimplementation
mirrors.

## Two protocols on one socket

The socket speaks **two line protocols**, discriminated per line:

- **v2** — a line whose trimmed form starts with `{` is a JSON request
  envelope. This is the modern protocol and carries almost everything.
- **v1** — any other non-empty line is a legacy space-delimited string command
  (`ping`, `auth <password>`, `notify_target …`, `list_windows`, …) that
  replies with a bare string (`PONG`, `OK: …`, `ERROR: …`).

Discrimination is a literal `{`-prefix check: `ControlRequestParser.lenientRequest`
requires `trimmed.hasPrefix("{")`
(`Packages/macOS/CmuxControlSocket/.../Wire/ControlRequestParser.swift:26`), and
the app's connection loop trims each line before dispatch
(`Sources/TerminalController.swift:1513`).

Framing is **newline-delimited, bare `\n` only**. `ControlClientLineReader`
splits on `\n`; CRLF is *not* a line terminator (Swift treats `\r\n` as one
grapheme), and clients must frame with bare `\n`
(`Packages/macOS/CmuxControlSocket/.../Server/ControlClientLineReader.swift:12-23`).
A read chunk that is not valid UTF-8 is dropped wholesale (`String(bytes:…) ?? ""`,
`ControlClientLineReader.swift:56`). Empty/whitespace-only lines are skipped by
the dispatcher (`TerminalController.swift:1514`).

## v2 request envelope

Wire form is a single JSON object per line:

```json
{"id":"client-1","method":"workspace.list","params":{"window_id":"…"}}
```

- `id` — echoed verbatim in the response; `null`/absent means fire-and-forget
  for a few methods (e.g. `feed.push`). Any JSON value is allowed.
- `method` — non-empty, whitespace-trimmed. Selects the command.
- `params` — object; missing or non-object `params` decode to `{}`.

Source: `ControlRequest.swift:1-27`, `ControlRequestParser.request(fromObject:)`
(`ControlRequestParser.swift:69-86`) — it trims `method`, defaults non-object
`params` to empty, and bridges values through `JSONValue`.

### Request parse classification (strict path)

`ControlRequestParser.request(fromLine:)` classifies each defect
(`ControlRequestParser.swift:42-64`), and `ControlResponseEncoder.response(for:)`
maps each to an exact reply (`ControlResponseEncoder.swift:78-98`):

| Defect | Response (no `id` key unless noted) |
| --- | --- |
| invalid UTF-8 | `{"ok":false,"error":{"code":"invalid_utf8","message":"Invalid UTF-8"}}` |
| invalid JSON | `{"ok":false,"error":{"code":"parse_error","message":"Invalid JSON"}}` |
| not a JSON object | `{"ok":false,"error":{"code":"invalid_request","message":"Expected JSON object"}}` |
| empty `method` | `{"id":<echoed>,"ok":false,"error":{"code":"invalid_request","message":"Missing method"}}` |

Note the deliberate asymmetry: the UTF-8/JSON/object defects predate id
extraction so those replies **omit the `id` key entirely**; only `missingMethod`
echoes the id (`ControlResponseEncoder.swift:70-97`). This package reproduces
that exactly.

## v2 response envelopes

From `ControlResponseEncoder` (`ControlResponseEncoder.swift:25-54`):

- Success: `{"id":<echo|null>,"ok":true,"result":<value>}`
- Failure: `{"id":<echo|null>,"ok":false,"error":{"code":…,"message":…[,"data":…]}}`

`error.data` is **omitted when absent** (`:46-48`). A missing id encodes as JSON
`null` (`:27`). Unencodable payloads collapse to the fixed
`{"ok":false,"error":{"code":"encode_error","message":"Failed to encode JSON"}}`
(`:13-14`). Any newline in the serialized string is escaped to `\\n` so the
line-oriented protocol never sees an embedded break (`:113-115`) — in practice a
no-op for `JSON.stringify`, kept for fidelity.

Common error codes observed: `invalid_params`, `not_found`, `unavailable`,
`invalid_state`, `protected`, `internal_error`, `method_not_found`,
`auth_required`, `auth_failed`, `auth_unconfigured`, `invalid_request`,
`parse_error`, `encode_error`.

**Unknown v2 method** → `{"id":…,"ok":false,"error":{"code":"method_not_found","message":"Unknown method"}}`
(`Sources/TerminalController.swift:1413`, `:2346`).
**Unknown v1 command** → `ERROR: Unknown command '<cmd>'. Use 'help' for available commands.`
(`Sources/TerminalController.swift:2093`).

### JSONValue semantics

`JSONValue` (`Wire/JSONValue.swift`) is the typed value model: null / bool / int
(exact `Int64`) / double / string / array / object. Bridging from Foundation is
lossless except integers beyond `Int64` (and decimals beyond `Double`) which
degrade to `double` (`JSONValue.swift:8-10`). JS `number` covers both int and
double; this package keeps the same precision caveat and does not distinguish
int vs double on the wire (JSON has one number type).

## Authentication

The password gate is **per-connection and only active when the socket's access
mode requires it** — i.e. the loopback-TCP / password mode. Unix-socket mode
authenticates by file permissions (0600) + peer-credential (`LOCAL_PEERPID` /
`LOCAL_PEERCRED` same-UID) checks instead, with **no password**
(`Sources/TerminalController.swift:1486-1507`, `:987`).

Flow (`Sources/TerminalController.swift:986-1000`, driven per line at `:1519` /
`:1562`):

1. Connection starts `authenticated = false` (`:1509`).
2. If `accessMode.requiresPasswordAuth` is false → auth is skipped entirely; every
   command passes (`:987-989`).
3. Otherwise each inbound line is checked **before dispatch**:
   - **v2 login**: a `{`-object with `method == "auth.login"` and string
     `params.password`. On match:
     - missing/!string password → `invalid_params` "auth.login requires params.password"
     - no server password configured → `auth_unconfigured` "Password mode is enabled but no socket password is configured in Settings."
     - wrong password → `auth_failed` "Invalid password"
     - correct → `{"id":…,"ok":true,"result":{"authenticated":true}}` and the
       connection is now authenticated (`:954-984`).
   - **v1 login**: a line equal to `auth` or starting with `auth ` (case-insensitive).
     Empty password → `ERROR: Missing password. Usage: auth <password>`; wrong →
     `ERROR: Invalid password`; correct → `OK: Authenticated`
     (`:929-952`).
   - **anything else while unauthenticated** → auth-required rejection: for a
     `{`-prefixed line, `v2Error(id, code:"auth_required", message:"Authentication
     required. Send auth <password> first.")`; otherwise the bare string
     `ERROR: Authentication required — send auth <password> first`
     (`:918-927`).

There is **no unauthenticated allowlist**: when password mode is on, even
`system.identify` / `system.ping` require prior `auth.login` (the gate at `:996`
rejects every not-yet-authenticated command). `auth.login`'s own success payload
also reports whether auth is required via `controlAuthPasswordRequired()`
(`Coordinator/System/…+SystemMisc.swift:9-16`).

Password source for cmux-win: `CMUX_SOCKET_PASSWORD`, aliased `CWINMUX_SOCKET_PASSWORD`
(per PLAN.md). The Swift side reads it from a `SocketControlPasswordStore`
(Settings/Keychain) rather than an env var; the env-var presentation is a
cmux-win decision consistent with how cmux injects `CMUX_SOCKET_PASSWORD` into
spawned shells (`docs/cli-contract.md:52`, `:266`).

## Capabilities & ping

- `system.ping` (v2) → `{"pong":true}` (`Sources/TerminalController.swift:1354-1355`, `:2202-2203`).
- v1 `ping` → bare `PONG` (`Sources/TerminalController.swift:1137-1138`).
- `system.capabilities` (v2) → `{"methods":[…], …}` — a big advertised method
  list including `events.stream` (`Sources/TerminalController.swift:2350-2469+`,
  `docs/cli-contract.md:430`). The CLI reaches it via `sendV2("system.capabilities")`
  (`CLI/cmux.swift:3588-3589`).

The cmux-win `capabilities` handler advertises the subset of methods the fork's
`AppFacade` actually implements, plus `system.ping`/`system.capabilities`/
`events.stream`, so clients discover real support rather than a hard-coded macOS
list. Field name is `methods` (array of dotted method strings).

## Event stream (`events.stream`)

`events.stream` takes over the connection: after the request, the server writes
NDJSON frames and the client stops sending commands
(`docs/events.md:54-56`, `Sources/CmuxEventStream.swift:13`).

Frame shapes (`docs/events.md:63-159`, ack builder at `Sources/CmuxEventBus.swift:263`):

- **ack** (always first): `{"type":"ack","protocol":"cmux-events","version":1,
  "boot_id":…,"subscription_id":…,"heartbeat_interval_seconds":15,
  "replay_count":N,"resume":{after_seq,requested_after_seq,oldest_seq,latest_seq,
  next_seq,gap},"filters":{names:[],categories:[]}}`.
- **event**: `{"type":"event","protocol":"cmux-events","version":1,"boot_id":…,
  "seq":N,"id":"<boot_id>-<seq>","name":…,"category":…,"source":…,"occurred_at":…,
  "workspace_id":…,"surface_id":…,"pane_id":…,"window_id":…,"payload":{…}}`.
- **heartbeat**: `{"type":"heartbeat","protocol":"cmux-events","version":1,
  "boot_id":…,"subscription_id":…,"latest_seq":N,"occurred_at":…}` — no `seq`.

Request params: `after_seq`/`after`, `names`/`name`, `categories`/`category`,
`include_heartbeats` (default true) (`docs/events.md:44-52`).

Delivery is **single union-scoped**: one process-wide monotonic `seq`, a bounded
in-memory replay buffer (4096 events), per-subscriber pending queue (1024, then
`slow_consumer` close), 16 KiB per-frame cap (`docs/events.md:172-180`,
`cli-contract.md:438-441`). This package implements a single `EventBus` that
assigns `seq`, retains a bounded ring, and fans out to subscribers — **not** a
per-subscriber poll loop (see PLAN.md dead-ends).

## Handle refs (`kind:N`)

Responses carry both raw UUIDs (`workspace_id`) and stable opaque short refs
(`workspace_ref: "workspace:2"`) minted by `ControlHandleRegistry`
(`Coordinator/ControlCommandCoordinator.swift:150-187`). A param that accepts a
handle takes a UUID string **or** a `kind:N` ref, resolved through the registry
(`:211-217`). Kinds seen: `window`, `workspace`, `pane`, `surface`. The CLI's
`--id-format refs|uuids|both` selects which form to print
(`docs/cli-contract.md:43`). This package mints refs monotonically per kind and
resolves either form on input.

## Representative payloads (mirrored field names)

`workspace.list` result (`Coordinator/Workspace/…+Workspace.swift:162-166`,
row at `:83-103`):

```json
{"window_id":"…","window_ref":"window:1","workspaces":[
  {"id":"…","ref":"workspace:1","index":0,"title":"web","custom_title":null,
   "has_custom_title":false,"description":null,"selected":true,"pinned":false,
   "listening_ports":[],"remote":null,"current_directory":null,"custom_color":null,
   "latest_conversation_message":null,"latest_submitted_message":null,
   "latest_submitted_at":null}]}
```

`workspace.select` / `.close` result: `{window_id,window_ref,workspace_id,workspace_ref}`
(`…+Workspace.swift:272-278`, `:314-320`). `not_found` →
`{"code":"not_found","message":"Workspace not found","data":{workspace_id,workspace_ref}}`.

`surface.list` result (`Coordinator/Surface/…+Surface.swift:174-180`, row at
`:149-171`): `{workspace_id,workspace_ref,surfaces:[{id,ref,index,type,title,
focused,pane_id,pane_ref,index_in_pane,selected_in_pane,…}],window_id,window_ref}`.

`surface.send_text` params: `{text, surface_id?/window_id?/workspace_id?}`;
`text` is taken raw (no trim), missing → `invalid_params` "Missing text"
(`…+Surface2.swift:210-244`).

`system.identify` result: the app's `v2Identify` payload (server identity +
caller context); shape is app-owned so cmux-win's `AppFacade.identify` returns
whatever it can supply, always `ok` (`Coordinator/System/…+System.swift:54-70`).

`notify` (CLI) maps to `notification.create` (explicit target/window),
`notification.create_for_caller` (ambient), or v1 `notify_target …`
(`CLI/cmux.swift:4973-5042`). Params: `{title, subtitle, body, …}`. Server
handling lands in cmux-win M3; the CLI sends it regardless (per M2 task).

## Client request/response

The reference client sends `{"id":UUID(),"method":…,"params":…}` and reads one
response line (`CLI/cmux.swift:2584-2612`). It surfaces a leading `ERROR:` plain
string directly, then parses JSON: `ok:true` → return `result`; else raise from
`error.{code,message}` (`:2600-2634`). This package's `ControlClient` mirrors
that: per-request UUID ids, a pending-by-id map, and a timeout.

## Transports

- **unix domain socket** (POSIX; the Linux dev/test path). Also works on Windows
  10+ AF_UNIX. Node `net.createServer`/`net.connect({ path })`.
- **named pipe** `\\.\pipe\<name>` (win32) — same `net` API with a pipe path;
  kept thin over the shared framing core, untestable on Linux.
- **loopback TCP** (`127.0.0.1:<port>` / `localhost:<port>`) — the WSL bridge,
  with mandatory password auth. Ref parse mirrors `parseRelayEndpoint`: a
  `host:port` with host `127.0.0.1`/`localhost` and a valid port, and NOT
  starting with `/` (`CLI/cmux.swift:2111-2128`).

One framing + auth + dispatch core is shared by all three; only the listen/connect
address differs.

## OPEN-QUESTIONs

- **TCP auth mechanism.** Upstream's loopback relay uses an **HMAC
  challenge–response** handshake (`cmux-relay-auth`, `relay_id` + nonce + HMAC-SHA256
  over a `SymmetricKey(relayToken)`), keyed by `~/.cmux/relay/<port>.auth` or
  `CMUX_RELAY_ID`/`CMUX_RELAY_TOKEN` (`CLI/cmux.swift:2226-2258`). That path is
  the **iOS/mobile** relay, which is an explicit cmux-win non-goal. PLAN.md instead
  specifies loopback-TCP + `CMUX_SOCKET_PASSWORD`. **Decision:** cmux-win's TCP
  transport uses the documented `auth.login`/`auth <password>` password gate
  (the same in-band handshake as macOS password mode), NOT the relay HMAC.
  Marked OPEN in case a later milestone needs mobile-relay parity.
- **Default transport on Windows.** AF_UNIX vs named pipe as the primary local
  transport is deferred (PLAN.md "decide default later"); both are implemented.
- **Oversized-line limit.** Swift's reader has no explicit max line length (it
  reads 4 KiB chunks and accumulates until `\n`). The 16 KiB cap in docs is for
  *event frames*, not requests. cmux-win adds a configurable request-line guard
  (default 1 MiB) to bound memory; chosen value, marked OPEN.
- **`system.capabilities` full field set.** Upstream returns `methods` plus other
  keys not fully enumerated here; cmux-win advertises `{methods:[…]}` scoped to
  implemented handlers. Extend if a client needs more capability metadata.
