/**
 * The real `cwinmux` bin wrapper: wires process IO and the control-protocol
 * client around the pure `runCli`. Bundled by scripts/bundle.mjs into
 * dist/cwinmux.cjs (single file, runnable via `node`; the Windows shim /
 * Electron RUN_AS_NODE packaging happens in app wiring).
 */
import { ControlClient } from "@cwinmux/control-protocol";
import { runCli } from "./cli.js";
import type { ClientFactory, CliIO } from "./io.js";

const io: CliIO = {
  stdout: (line) => process.stdout.write(line + "\n"),
  stderr: (line) => process.stderr.write(line + "\n"),
  env: process.env,
  platform: process.platform,
};

const clientFactory: ClientFactory = async (socketRef, options) =>
  ControlClient.connect(socketRef, options);

runCli(process.argv.slice(2), io, clientFactory)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
