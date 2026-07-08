/**
 * Transport layer: unix domain socket (posix — the Linux dev/test path; also
 * Windows 10+ AF_UNIX), win32 named pipe (`\\.\pipe\<name>` — thin over the
 * same framing core, Node's `net` treats a pipe path like a socket path), and
 * loopback TCP (the WSL bridge, mandatory password auth).
 *
 * All three share one framing/auth/dispatch core (ControlServer); this module
 * only differs in how it binds/connects.
 */
import * as fs from "node:fs";
import * as net from "node:net";
import { parseSocketRef, type SocketRef } from "./socket-ref.js";

export interface TransportListener {
  readonly ref: SocketRef;
  close(): Promise<void>;
}

export interface ListenCallbacks {
  onConnection(socket: net.Socket, transport: SocketRef): void;
}

function unlinkStaleUnixSocket(path: string): void {
  try {
    const stat = fs.statSync(path);
    if (stat.isSocket()) {
      fs.unlinkSync(path);
    }
  } catch {
    // Missing file: nothing to clean.
  }
}

/**
 * Binds a listener for a parsed socket ref and hands accepted sockets to the
 * framing core. Unix sockets get a stale-file unlink plus 0600 permissions
 * (the upstream unix security boundary); TCP binds strictly to the loopback
 * host from the ref.
 */
export async function listen(
  refOrString: SocketRef | string,
  callbacks: ListenCallbacks,
): Promise<TransportListener> {
  const ref = typeof refOrString === "string" ? parseSocketRef(refOrString) : refOrString;
  const server = net.createServer((socket) => callbacks.onConnection(socket, ref));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    const onListening = () => {
      server.removeListener("error", reject);
      resolve();
    };
    switch (ref.kind) {
      case "unix":
        unlinkStaleUnixSocket(ref.path);
        server.listen(ref.path, onListening);
        break;
      case "pipe":
        server.listen(ref.path, onListening);
        break;
      case "tcp":
        server.listen(ref.port, ref.host, onListening);
        break;
    }
  });

  if (ref.kind === "unix") {
    try {
      fs.chmodSync(ref.path, 0o600);
    } catch {
      // Best-effort on platforms without unix permissions semantics.
    }
  }

  // For TCP, resolve the ACTUAL bound port. An ephemeral bind (`:0`, used by
  // the WSL relay so it never collides) only learns its port after listen();
  // callers (the relay-file writer) need the real value, so surface it here.
  let effectiveRef = ref;
  if (ref.kind === "tcp") {
    const address = server.address();
    if (address !== null && typeof address === "object") {
      effectiveRef = { kind: "tcp", host: ref.host, port: address.port };
    }
  }

  return {
    ref: effectiveRef,
    close(): Promise<void> {
      return new Promise((resolve) => {
        server.close(() => {
          if (ref.kind === "unix") {
            unlinkStaleUnixSocket(ref.path);
          }
          resolve();
        });
      });
    },
  };
}

/** Connects a client socket for a parsed socket ref. */
export function connect(refOrString: SocketRef | string): Promise<net.Socket> {
  const ref = typeof refOrString === "string" ? parseSocketRef(refOrString) : refOrString;
  return new Promise((resolve, reject) => {
    const socket =
      ref.kind === "tcp"
        ? net.connect({ host: ref.host, port: ref.port })
        : net.connect({ path: ref.path });
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      resolve(socket);
    });
  });
}
