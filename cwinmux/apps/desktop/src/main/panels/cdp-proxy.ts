/**
 * Passive CDP (Chrome DevTools Protocol) proxy for the in-app browser panes.
 *
 * PORTED from amirlehmam/wmux `src/main/cdp-proxy.ts` (MIT) — the loopback HTTP
 * discovery endpoints (`/json/version`, `/json/list`) and, critically, the two
 * DNS-rebinding / Origin guards (`isAllowedCdpHost`, `isAllowedCdpOrigin`) are
 * carried over verbatim; see apps/desktop/ATTRIBUTION.md. The only substantive
 * change is dropping the `ws` dependency for a small self-contained RFC 6455
 * text-frame server so cmux-win adds no native/runtime deps, and resolving the
 * target webContents through a callback (the active browser pane) rather than a
 * mutable setter.
 *
 * SECURITY POSTURE (unchanged from the port): the proxy is OPT-IN
 * (`CWINMUX_CDP_PROXY=1`, default OFF), binds 127.0.0.1 only, and exposes the
 * full CDP surface of the browser pane's webContents — including
 * `Runtime.evaluate` (arbitrary JS in the page) — so it is RCE-equivalent for
 * anything that can open the socket. Two guards mirror Chrome's own
 * remote-debugging policy so a malicious page in the user's OTHER browser can't
 * drive it: the Host header must be a loopback literal (or absent, for native
 * clients), and the WebSocket upgrade Origin must be absent (legit CDP clients
 * like chrome-devtools-mcp / puppeteer-core send none; page-initiated
 * WebSockets always send one). Enable it only to let a local agent tool drive
 * the browser panes.
 */
import http from "node:http";
import crypto from "node:crypto";
import type { Duplex } from "node:stream";
import { webContents } from "electron";

const DEFAULT_PORT = 9222;
const MAX_PORT = 9230;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// --- DNS-rebinding / Origin guards (verbatim port; see module doc) -----------

export function isAllowedCdpHost(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined) return true;
  let host = hostHeader.trim();
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    host = end === -1 ? host.slice(1) : host.slice(1, end);
  } else {
    const colon = host.indexOf(":");
    if (colon !== -1 && host.indexOf(":", colon + 1) === -1) {
      host = host.slice(0, colon);
    }
  }
  host = host.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0:0:0:0:0:0:0:1";
}

export function isAllowedCdpOrigin(origin: string | undefined): boolean {
  if (origin === undefined || origin === "") return true;
  if (origin.toLowerCase().startsWith("devtools://")) return true;
  return false;
}

// --- minimal RFC 6455 text-frame helpers -------------------------------------

function encodeTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Pull as many complete frames as `buf` holds; returns messages + the rest. */
function drainFrames(buf: Buffer): { messages: string[]; closed: boolean; rest: Buffer } {
  const messages: string[] = [];
  let closed = false;
  let offset = 0;
  for (;;) {
    if (buf.length - offset < 2) break;
    const b0 = buf[offset]!;
    const b1 = buf[offset + 1]!;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = offset + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      len = Number(buf.readBigUInt64BE(p));
      p += 8;
    }
    let mask: Buffer | null = null;
    if (masked) {
      if (buf.length - p < 4) break;
      mask = buf.subarray(p, p + 4);
      p += 4;
    }
    if (buf.length - p < len) break;
    const payload = buf.subarray(p, p + len);
    if (mask) {
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!;
    }
    offset = p + len;
    if (opcode === 0x8) {
      closed = true;
      break;
    }
    if (opcode === 0x1 || opcode === 0x0) messages.push(payload.toString("utf8"));
    // opcode 0x9 (ping) / 0xA (pong) are ignored — CDP clients don't need them.
  }
  return { messages, closed, rest: buf.subarray(offset) };
}

export interface CdpProxyOptions {
  /** Resolve the current browser pane's webContents id (null = none open). */
  resolveTarget: () => number | null;
}

export class CDPProxy {
  private server: http.Server | null = null;
  private port = DEFAULT_PORT;
  private activeSocket: Duplex | null = null;

  constructor(private readonly opts: CdpProxyOptions) {}

  private getPageInfo(): { title: string; url: string } {
    const id = this.opts.resolveTarget();
    if (id === null) return { title: "", url: "" };
    try {
      const wc = webContents.fromId(id);
      return { title: wc?.getTitle() || "", url: wc?.getURL() || "" };
    } catch {
      return { title: "", url: "" };
    }
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (!isAllowedCdpHost(req.headers.host)) {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: "Forbidden host" }));
        return;
      }
      if (req.url === "/json/version") {
        const chrome = process.versions.chrome || "0.0.0.0";
        const chromeMajor = chrome.split(".")[0];
        const v8 = (process.versions.v8 || "").split("-")[0];
        res.end(
          JSON.stringify({
            Browser: `Chrome/${chrome}`,
            "Protocol-Version": "1.3",
            "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`,
            "V8-Version": v8,
            "WebKit-Version": "537.36",
            webSocketDebuggerUrl: `ws://localhost:${this.port}/devtools/browser/1`,
          }),
        );
        return;
      }
      if (req.url === "/json/list" || req.url === "/json") {
        const page = this.getPageInfo();
        res.end(
          JSON.stringify([
            {
              description: "",
              devtoolsFrontendUrl: "",
              id: "1",
              type: "page",
              title: page.title,
              url: page.url,
              webSocketDebuggerUrl: `ws://localhost:${this.port}/devtools/page/1`,
            },
          ]),
        );
        return;
      }
      if (req.url === "/json/protocol") {
        res.end("{}");
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });

    // WebSocket upgrade: apply BOTH the loopback Host guard and the Origin
    // guard before completing the handshake (WebSockets bypass CORS, so a
    // passing Host is not sufficient).
    this.server.on("upgrade", (req, socket) => {
      if (!isAllowedCdpHost(req.headers.host) || !isAllowedCdpOrigin(req.headers.origin as string | undefined)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      const key = req.headers["sec-websocket-key"];
      if (typeof key !== "string") {
        socket.destroy();
        return;
      }
      const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      this.handleConnection(socket);
    });

    this.server.on("error", () => {});

    for (let p = DEFAULT_PORT; p <= MAX_PORT; p++) {
      try {
        await new Promise<void>((resolve, reject) => {
          this.server!.once("error", reject);
          this.server!.listen(p, "127.0.0.1", () => {
            this.server!.removeAllListeners("error");
            this.port = p;
            resolve();
          });
        });
        console.log(`[cmux-win] CDP proxy listening on 127.0.0.1:${p} (opt-in; loopback only)`);
        return;
      } catch {
        continue;
      }
    }
    console.warn("[cmux-win] CDP proxy: all ports 9222-9230 busy");
  }

  private handleConnection(socket: Duplex): void {
    const id = this.opts.resolveTarget();
    if (id === null) {
      socket.end();
      return;
    }
    const wc = webContents.fromId(id);
    if (!wc) {
      socket.end();
      return;
    }
    this.activeSocket = socket;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    } catch (err) {
      console.warn("[cmux-win] CDP proxy: debugger.attach failed:", err);
    }

    const onDebuggerMessage = (_e: unknown, method: string, params: unknown): void => {
      if (!socket.destroyed) socket.write(encodeTextFrame(JSON.stringify({ method, params })));
    };
    wc.debugger.on("message", onDebuggerMessage);

    let buffer: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { messages, closed, rest } = drainFrames(buffer);
      buffer = rest;
      for (const text of messages) {
        void this.dispatchCommand(wc, socket, text);
      }
      if (closed) socket.end();
    });

    const cleanup = (): void => {
      try {
        wc.debugger.removeListener("message", onDebuggerMessage);
      } catch {
        /* ignore */
      }
      if (this.activeSocket === socket) this.activeSocket = null;
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
    console.log("[cmux-win] CDP proxy: client connected");
  }

  private async dispatchCommand(wc: Electron.WebContents, socket: Duplex, text: string): Promise<void> {
    let msg: { id?: number; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.method !== "string") return;
    if (wc.isDestroyed() || !wc.debugger.isAttached()) {
      socket.write(
        encodeTextFrame(JSON.stringify({ id: msg.id, error: { code: -32000, message: "Browser not attached" } })),
      );
      return;
    }
    try {
      const result = await wc.debugger.sendCommand(msg.method, msg.params || {});
      socket.write(encodeTextFrame(JSON.stringify({ id: msg.id, result })));
    } catch (err) {
      socket.write(
        encodeTextFrame(
          JSON.stringify({ id: msg.id, error: { code: -32000, message: (err as Error).message } }),
        ),
      );
    }
  }

  stop(): void {
    try {
      this.activeSocket?.destroy();
    } catch {
      /* ignore */
    }
    this.activeSocket = null;
    this.server?.close();
    this.server = null;
  }

  getPort(): number {
    return this.port;
  }
}
