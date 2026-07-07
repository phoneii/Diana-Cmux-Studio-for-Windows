import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("root element missing");

// No StrictMode: its dev-only double-mount would spawn/kill a PTY twice.
createRoot(container).render(<App />);
