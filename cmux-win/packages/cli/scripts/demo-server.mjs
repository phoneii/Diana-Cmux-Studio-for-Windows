#!/usr/bin/env node
/**
 * End-to-end demo server: a ControlServer + InMemoryFacade on a unix socket.
 * Usage: node scripts/demo-server.mjs <socket-path>
 * Prints READY when listening; stops on SIGTERM/SIGINT.
 */
import {
  attachFacade,
  ControlServer,
  InMemoryFacade,
} from "@cmux-win/control-protocol";

const socketPath = process.argv[2];
if (!socketPath) {
  console.error("usage: demo-server.mjs <socket-path>");
  process.exit(2);
}

const server = new ControlServer();
const facade = new InMemoryFacade({
  eventBus: server.events,
  workspaces: [
    { title: "main", surfaceTitles: ["pwsh"] },
    { title: "agents", surfaceTitles: ["claude", "codex"] },
  ],
});
attachFacade(server, facade);

await server.listen(socketPath);
console.log(`READY ${socketPath}`);

const stop = async () => {
  await server.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
