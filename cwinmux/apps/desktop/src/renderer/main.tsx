import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installControlBridge } from "./control-bridge";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";

// M2p2: answer control-facade requests from main (CLI/socket commands execute
// against the renderer store). Installed before render so early requests
// (e.g. a CLI already waiting on the socket) see the seeded store.
installControlBridge();

const container = document.getElementById("root");
if (!container) throw new Error("root element missing");

// No StrictMode: its dev-only double-mount would double-attach terminal panes.
createRoot(container).render(<App />);
