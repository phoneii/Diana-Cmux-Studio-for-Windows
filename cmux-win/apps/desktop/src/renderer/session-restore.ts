/**
 * Renderer-side session persistence + restore wiring (M3b).
 *
 * The main process owns the crash-safe SessionStore; this module is the
 * renderer half of INTEGRATION.md's contract:
 *
 *   SAVE — build a SessionSnapshot from the workspace store and push it to
 *   main (`window.cwinmux.saveSession`, which main debounces + persists). Two
 *   cadences: a debounced LAYOUT-only save on every store change (cheap, no
 *   scrollback) and a slower interval + pagehide FULL save that also captures
 *   each surface's serialized scrollback (tail-capped at 400K chars). Scrollback
 *   capture is deliberately OFF the per-keystroke path — it only runs on the
 *   interval / flush cadence. When a snapshot omits a surface's scrollback the
 *   store keeps the previously-written sidecar, so layout saves lose nothing.
 *
 *   RESTORE — happens before React renders (see main.tsx): fetch the restore
 *   payload, prime per-surface scrollback/cwd/shell into the terminal-instance
 *   cache, then hydrate the workspace store. TerminalPane then mounts each
 *   surface exactly once (idempotent spawn), writing scrollback + the divider
 *   before the respawned PTY attaches.
 */
import { useWorkspaceStore } from "./store/workspaceStore";
import { useAgentStore } from "./store/agentStore";
import { getPane } from "./pane-registry";
import { primeRestore, type RestoreSurface } from "./terminal-instance";
import { agentCommand } from "./agent-launch";
import type { DianaPane, DianaProfile } from "../shared/diana";
import type { SessionSnapshot } from "../shared/ipc";
import type {
  SurfaceSnapshot,
  TreeNodeSnapshot,
  WorkspaceSnapshot,
} from "@cmux-win/session-store";

/** cmux `maxScrollbackCharactersPerTerminal`. */
const MAX_SCROLLBACK_CHARS = 400_000;
const LAYOUT_DEBOUNCE_MS = 800;
const SCROLLBACK_INTERVAL_MS = 8_000; // cmux autosaveInterval

/**
 * The resume line for a pane's Claude or Codex chat in its shell, or null: go to the
 * chat's folder, set the account, `claude --resume <id>` (or `codex resume <id>`). The folder is in the
 * line itself because main re-stamps a snapshot's cwd with the shell's real cwd
 * (seen 2026-11-28: panes reopened in the home folder, Claude asked to trust it
 * home folder and exited).
 */
export function chatResumeCommand(chat: { sessionId: string; cwd: string; configDir: string | null }, shell: string, provider: "claude" | "codex" = "claude"): string | null {
  if (/[\x00-\x1f]/.test(chat.cwd)) return null;
  let cd: string;
  if (shell === "powershell" || shell === "pwsh") cd = `Set-Location -LiteralPath '${chat.cwd.replaceAll("'", "''")}'; `;
  else if (shell === "cmd") { if (/["%]/.test(chat.cwd)) return null; cd = `cd /d "${chat.cwd}" && `; }
  else if (["bash", "zsh", "posix", "wsl"].includes(shell)) cd = `cd '${chat.cwd.replaceAll("'", "'\\''")}' && `;
  else return null;
  try {
    return cd + agentCommand({ id: "resume", name: provider, provider, configDir: chat.configDir }, shell, chat.sessionId, null).replace(/\r$/, "");
  } catch { return null; }
}

/** Tail-truncate a serialized buffer to the cmux cap, on a line boundary. */
function capScrollback(text: string): string {
  if (text.length <= MAX_SCROLLBACK_CHARS) return text;
  const tail = text.slice(text.length - MAX_SCROLLBACK_CHARS);
  const nl = tail.indexOf("\n");
  return nl >= 0 ? tail.slice(nl + 1) : tail;
}

/**
 * Build a SessionSnapshot from the current workspace store. When
 * `captureScrollback` is true, each live surface's xterm buffer is serialized
 * (tail-capped); otherwise scrollback is left undefined (store keeps sidecars).
 * `appVersion`/`platform` are placeholders — main stamps the authoritative
 * values on save.
 */
export function buildSnapshot(captureScrollback: boolean): SessionSnapshot {
  const s = useWorkspaceStore.getState();

  const agentView = useAgentStore.getState().view.surfaces;
  const surfaces: Record<string, SurfaceSnapshot> = {};
  for (const [id, meta] of Object.entries(s.surfaces)) {
    const snap: SurfaceSnapshot & {
      diana?: DianaPane;
      profile?: DianaProfile;
      name?: string;
      kind?: string;
      url?: string | null;
      filePath?: string | null;
    } = {
      ...(meta.diana ? { diana: meta.diana } : {}),
      ...(meta.profile ? { profile: meta.profile } : {}),
      ...(meta.name ? { name: meta.name } : {}),
      id,
      shell: meta.shell,
      cwd: meta.cwd,
      title: meta.title,
      // M4: preserve the WSL distro so a restored WSL surface respawns in the
      // same distro (and the sidebar keeps its "(WSL)" label).
      distro: meta.distro,
    };
    // M6: persist the surface kind + browser URL / panel file so a restored
    // browser pane reloads its page and panels re-render. These ride the
    // snapshot as extra fields (session-store spreads unknown keys through
    // save + load, so no schema-package change is required).
    if (meta.kind !== "terminal") {
      snap.kind = meta.kind;
      snap.url = meta.url;
      snap.filePath = meta.filePath;
    }
    // M5: if an agent session is live on this surface, record it so a restored
    // surface re-runs its resume command (agent re-attaches its conversation).
    const agent = agentView[id];
    // A sleeping pane (pane-sleep.ts) has no claude.exe, but its chat still comes back on restart.
    const chat = agent?.chat ?? agent?.sleeping?.chat ?? null;
    const chatResume = chat ? chatResumeCommand(chat, meta.shell) : null;
    const codex = agent?.codexChat ?? null;
    const codexResume = codex ? chatResumeCommand(codex, meta.shell, "codex") : null;
    if (chat && chatResume) {
      // The Claude chat open in this pane (from Claude's session files): resume
      // it in its own folder with the same account.
      snap.agentId = "claude";
      snap.agentSessionId = chat.sessionId;
      snap.agentResumeCommand = chatResume;
    } else if (codex && codexResume) {
      // Owner 2026-12-24: Codex panes come back too, same folder and CODEX_HOME.
      snap.agentId = "codex";
      snap.agentSessionId = codex.sessionId;
      snap.agentResumeCommand = codexResume;
    } else if (agent && agent.sessionId && agent.resumeCommand) {
      snap.agentId = agent.agentId;
      snap.agentSessionId = agent.sessionId;
      snap.agentResumeCommand = agent.resumeCommand;
    }
    if (captureScrollback) {
      const raw = getPane(id)?.serialize();
      if (typeof raw === "string") snap.scrollback = capScrollback(raw);
    }
    surfaces[id] = snap;
  }

  const workspaces: WorkspaceSnapshot[] = s.workspaces.map((ws) => {
    const snap: WorkspaceSnapshot = {
      id: ws.id,
      customTitle: ws.customTitle,
      tree: ws.tree as TreeNodeSnapshot,
      focusedSurfaceId: ws.focusedSurfaceId,
    };
    // M9: persist canvas mode + rects whenever any exist (survives toggle-back).
    if (ws.layoutMode === "canvas") snap.layoutMode = "canvas";
    if (ws.canvasPanes.length > 0) snap.canvasPanes = ws.canvasPanes;
    return snap;
  });

  return {
    workspaces,
    activeWorkspaceId: s.activeWorkspaceId,
    surfaces,
    sidebarCollapsed: s.sidebarCollapsed,
    sidebarWidth: s.sidebarWidth,
    wsSeq: s.wsSeq,
    surfaceSeq: s.surfaceSeq,
    nodeSeq: s.nodeSeq,
    appVersion: "0.0.0", // stamped by main
    platform: "renderer", // stamped by main
  };
}

/** Capture a full snapshot (with scrollback) and push it to main now. */
export function flushSessionNow(): void {
  try {
    window.cwinmux.saveSession(buildSnapshot(true));
  } catch {
    /* main may be tearing down */
  }
}

/**
 * Install the autosave cadences. Returns an unsubscribe (HMR hygiene). Restore
 * hydration is NOT done here — it happens pre-render in main.tsx so no terminal
 * instances double-spawn.
 */
export function installSessionAutosave(): () => void {
  let layoutTimer: ReturnType<typeof setTimeout> | null = null;

  const saveLayout = (): void => {
    // Layout-only (no scrollback): cheap, coalesced by main's debounce too.
    window.cwinmux.saveSession(buildSnapshot(false));
  };

  const scheduleLayout = (): void => {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = setTimeout(saveLayout, LAYOUT_DEBOUNCE_MS);
  };

  // Save on every layout mutation (split, focus, reorder, rename, resize…).
  const offStore = useWorkspaceStore.subscribe(scheduleLayout);

  // Slower cadence: full snapshot with scrollback capture.
  const interval = setInterval(() => flushSessionNow(), SCROLLBACK_INTERVAL_MS);

  // Final full snapshot on teardown so the last scrollback is captured before
  // main's before-quit flushSync persists it.
  const onPageHide = (): void => flushSessionNow();
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("beforeunload", onPageHide);

  // An initial full snapshot so a very short session still persists layout.
  flushSessionNow();

  return () => {
    if (layoutTimer) clearTimeout(layoutTimer);
    clearInterval(interval);
    offStore();
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("beforeunload", onPageHide);
  };
}

/**
 * Restore the previous session BEFORE render: prime scrollback/cwd/shell into
 * the terminal-instance cache and hydrate the workspace store. No-op when there
 * is nothing to restore (first launch / disabled / unrecoverable).
 */
export async function restoreSessionBeforeRender(): Promise<void> {
  let payload: Awaited<ReturnType<typeof window.cwinmux.getRestore>>;
  try {
    payload = await window.cwinmux.getRestore();
  } catch {
    return;
  }
  if (!payload) return;
  const { snapshot } = payload;
  if (snapshot.workspaces.length === 0) return;

  const restoreMap: Record<string, RestoreSurface> = {};
  for (const [id, surface] of Object.entries(snapshot.surfaces)) {
    restoreMap[id] = {
      scrollback: surface.scrollback ?? null,
      cwd: surface.cwd,
      shell: surface.shell,
      distro: surface.distro ?? null,
      // Owner 2026-11-28: every restart brings each chat back, so the pane
      // types its saved resume command once its shell is up.
      resumeCommand: surface.agentResumeCommand ? surface.agentResumeCommand + "\r" : null,
    };
  }
  primeRestore(restoreMap);
  useWorkspaceStore.getState().hydrate(snapshot);
}
