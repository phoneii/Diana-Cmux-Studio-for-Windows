// Test fixture (not part of the package's public API): a child process that
// opens a real TCP listener and reports its port back to the parent over the
// fork() IPC channel, then stays alive so ports.test.ts can exercise real
// process-subtree expansion (parent pid -> this child pid -> its socket
// inode) against an actual /proc tree, not a mock.
import net from "node:net";

const server = net.createServer();
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    process.send?.(address.port);
  }
});

// Keep the event loop alive until the parent kills us.
setInterval(() => {}, 60_000);
