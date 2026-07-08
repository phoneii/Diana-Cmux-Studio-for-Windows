/**
 * The real `cmux-win` bin wrapper: wires process IO and the control-protocol
 * client around the pure `runCli`. Bundled by scripts/bundle.mjs into
 * dist/cmux-win.cjs (single file, runnable via `node`; the Windows shim /
 * Electron RUN_AS_NODE packaging happens in app wiring).
 */
import { ControlClient } from "@cmux-win/control-protocol";
import { resolveRelayConnection } from "@cmux-win/wsl";
import { runCli } from "./cli.js";
import type { ClientFactory, CliIO } from "./io.js";

const io: CliIO = {
  stdout: (line) => process.stdout.write(line + "\n"),
  stderr: (line) => process.stderr.write(line + "\n"),
  env: process.env,
  platform: process.platform,
};

/**
 * Connect, transparently following a WSL RELAY FILE. When CMUX_SOCKET_PATH
 * points at a regular file that parses as relay JSON (the case inside a WSL
 * distro, where the app exports the /mnt/c relay path), resolve it to the
 * loopback-TCP endpoint + password from the sibling relay.pw and connect there.
 * The SAME binary therefore works on Windows (named pipe / unix) and inside WSL
 * (relay → TCP). Any other socket ref connects unchanged.
 */
const clientFactory: ClientFactory = async (socketRef, options) => {
  const relay = resolveRelayConnection(socketRef);
  if (relay !== null) {
    const password = relay.password ?? options.password;
    return ControlClient.connect(relay.socketRef, password !== undefined ? { password } : {});
  }
  return ControlClient.connect(socketRef, options);
};

runCli(process.argv.slice(2), io, clientFactory)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
