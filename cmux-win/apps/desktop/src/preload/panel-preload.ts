/**
 * M6: panel preload for the reused webviews panels (markdown + diff). Provides
 * `window.cmuxAgentBridge` — the SAME contract cmux's webviews expect
 * (webviews/src/agent-session/shared/bridge.ts): `applyTheme(theme)` and
 * `receive(event)`, plus a `subscribe(cb)` for pages to observe events. Where
 * cmux's native (Swift) side calls `window.cmuxAgentBridge.receive(...)` over a
 * WKScriptMessageHandler, cmux-win's main process pushes events over an
 * ipcRenderer channel which this preload fans out to the page — the Electron
 * equivalent, exposed via contextBridge so the sandboxed page never touches
 * Node. Theme events set the ghostty-appearance CSS custom properties so the
 * diff viewer themes exactly like it does in cmux.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

type Listener = (event: unknown) => void;

interface AgentTheme {
  isDark?: boolean;
  [key: string]: unknown;
}

const listeners = new Set<Listener>();

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** Apply an appearance theme to the page root as `--panel-*` CSS variables. */
function applyTheme(theme: AgentTheme): void {
  if (typeof document === "undefined" || !theme) return;
  const root = document.documentElement;
  const isDark = theme.isDark !== false;
  root.dataset.theme = isDark ? "dark" : "light";
  root.classList.toggle("dark", isDark);
  root.classList.toggle("light", !isDark);
  root.style.colorScheme = isDark ? "dark" : "light";
  for (const [key, value] of Object.entries(theme)) {
    if (key === "isDark" || typeof value !== "string") continue;
    root.style.setProperty(`--panel-${kebab(key)}`, value);
  }
}

const bridge = {
  applyTheme(theme: AgentTheme): void {
    applyTheme(theme);
  },
  receive(event: unknown): void {
    if (event && typeof event === "object" && (event as { type?: string }).type === "app.theme") {
      applyTheme((event as { theme: AgentTheme }).theme);
    }
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        /* a page listener throwing must not break the bridge */
      }
    }
  },
  /** Page-side subscription to bridge events; returns an unsubscribe. */
  subscribe(cb: Listener): () => void {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
};

contextBridge.exposeInMainWorld("cmuxAgentBridge", bridge);

// Main → page: theme + content events (diff.set, app.theme, …).
ipcRenderer.on("panel:bridge-event", (_e: IpcRendererEvent, event: unknown) => {
  bridge.receive(event);
});
