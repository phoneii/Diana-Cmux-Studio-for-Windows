import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SettingsApp } from "./settings/SettingsApp";
import { installControlBridge } from "./control-bridge";
import { restoreSessionBeforeRender } from "./session-restore";
import { initializeDiana } from "./diana-state";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "./settings/settings.css";
import "./diana.css";

const container = document.getElementById("root");
if (!container) throw new Error("root element missing");

// M7: the Settings window shares this bundle via a `#settings` hash route. It
// is a lightweight config UI — no control bridge, no session restore, no PTYs.
if (window.location.hash.startsWith("#settings")) {
  const section = window.location.hash.replace(/^#settings\/?/, "") || null;
  createRoot(container).render(<SettingsApp initialSection={section} />);
} else {
  // M2p2: answer control-facade requests from main (CLI/socket commands execute
  // against the renderer store). Installed before render so early requests
  // (e.g. a CLI already waiting on the socket) see the seeded store.
  installControlBridge();

  // M3b: hydrate the previous session (store + primed scrollback/cwd/shell)
  // BEFORE the first render, so TerminalPane mounts each restored surface
  // exactly once (no double-spawn) and writes scrollback before its PTY
  // attaches. On a fresh launch this is a no-op and the store keeps its seeded
  // single workspace.
  void restoreSessionBeforeRender().then(initializeDiana).finally(() => {
    // No StrictMode: its dev-only double-mount would double-attach terminal panes.
    createRoot(container).render(<App />);
  });
}
