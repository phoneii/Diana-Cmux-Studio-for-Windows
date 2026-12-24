/**
 * Typed IPC contract shared by main, preload, and renderer.
 *
 * Channel names and payload shapes live here so all three processes agree on
 * one definition. Terminal domain types (SurfaceId, SpawnSpec, ShellKind) come
 * from the stable SessionHost contract in packages/pty; OSC event and theme
 * shapes come from @cmux-win/osc and @cmux-win/ghostty-theme (type-only imports,
 * erased at build — no node code leaks into the preload/renderer bundles).
 */
import type { SpawnSpec, ShellKind, SurfaceId } from "../../../../packages/pty/src/session-host";
import type {
  OscTerminalEvent,
  OscNotificationSource,
  PromptMark,
} from "@cmux-win/osc";
import type { Appearance, ThemeCatalogEntry, XtermTheme } from "@cmux-win/ghostty-theme";
import type { JumpTarget, NotificationView } from "@cmux-win/notifications";
import type { MetadataSnapshot } from "@cmux-win/metadata";
import type { SessionSnapshot } from "@cmux-win/session-store";
import type { CmuxWinConfig, JsonValue } from "@cmux-win/config";
import type { BindingConflict } from "@cmux-win/keybindings";
import type { DianaContext, DianaProfile, DianaUsage } from "./diana";

export type { SurfaceId, ShellKind };
export type { OscTerminalEvent, OscNotificationSource, PromptMark };
export type { Appearance, XtermTheme, ThemeCatalogEntry };
export type { CmuxWinConfig, JsonValue } from "@cmux-win/config";
export type { BindingConflict } from "@cmux-win/keybindings";
export type { JumpTarget, NotificationView } from "@cmux-win/notifications";
export type {
  MetadataSnapshot,
  GitStatusSnapshot,
  PrSnapshot,
  PrState,
  PrChecksStatus,
} from "@cmux-win/metadata";
export type { SessionSnapshot } from "@cmux-win/session-store";

/** Channel identifiers. Keep them namespaced (`term:`) for the growing surface. */
export const Channels = {
  dianaContext: "diana:context",
  dianaSaveProfiles: "diana:save-profiles",
  dianaPickDirectory: "diana:pick-directory",
  dianaUsage: "diana:usage",
  dianaPickAccount: "diana:pick-account",
  dianaReadClipboard: "diana:read-clipboard",
  dianaSaveImage: "diana:save-image",
  dianaImageThumb: "diana:image-thumb",
  spawn: "term:spawn",
  write: "term:write",
  resize: "term:resize",
  kill: "term:kill",
  data: "term:data",
  exit: "term:exit",
  // M1: OSC-derived terminal events (observe-only, routed from main).
  title: "term:title",
  promptMark: "term:prompt-mark",
  notification: "term:notification",
  getOscEvents: "term:get-osc-events",
  // M1: open a web link discovered by the web-links addon in the OS browser.
  openExternal: "term:open-external",
  // M1: theme engine — main resolves appearance, renderer applies it.
  theme: "term:theme",
  getTheme: "term:get-theme",
  // M2p2: control-plane facade bridge — main invokes renderer store actions
  // (request/response with correlation ids; see main/control/renderer-bridge).
  ctlRequest: "ctl:request",
  ctlResponse: "ctl:response",
  // M3a: notification state machine (owned by main; see main/notifications).
  //   notifState  — main pushes the whole NotificationView on every change.
  //   notifGet    — renderer pulls the current view on mount.
  //   notifAction — renderer-driven mutation (mark read / dismiss / jump…).
  //   notifFocus  — renderer pushes its focus picture (active ws + focused
  //                 surface per ws) so main computes suppression/withdraw.
  notifState: "notif:state",
  notifGet: "notif:get",
  notifAction: "notif:action",
  notifFocus: "notif:focus",
  // M3b: sidebar metadata (git branch/dirty/ahead-behind, PR chip, ports).
  //   metadataUpdate — main pushes one workspace's merged snapshot on change.
  //   metadataGet    — renderer pulls the whole map on mount.
  metadataUpdate: "metadata:update",
  metadataGet: "metadata:get",
  // M3b: session persistence + restore.
  //   sessionSave       — renderer pushes a full snapshot (debounced upstream).
  //   sessionGetRestore — renderer pulls the restore payload at boot (or null).
  sessionSave: "session:save",
  sessionGetRestore: "session:get-restore",
  // M4: WSL2 — shell catalog for the "+"/palette picker, distro enumeration.
  shellCatalogGet: "shell:catalog-get",
  wslListDistros: "wsl:list-distros",
  // M5: agents — per-surface agent runtime state (detector/activity/hooks
  // merged in main), coalesced to the renderer for the sidebar + pane dot.
  //   agentState    — main pushes the whole AgentStateView on change (100ms).
  //   agentGetState — renderer pulls the current view on mount.
  //   agentSessions — renderer requests the resume-session list for a cwd.
  agentState: "agent:state",
  agentGetState: "agent:get-state",
  agentSessions: "agent:sessions",
  /** A restored chat is resuming: accept its folder-trust prompt once. */
  agentAnswerTrust: "agent:answer-trust",
  /** A sleeping pane: "wake" types its resume line, "shell" leaves it as a plain shell. */
  agentSleepAction: "agent:sleep-action",
  /** The owner moves a pane's chat to another Claude account: resolves to why it refused, or null. */
  agentSwitchAccount: "agent:switch-account",
  // M6: composited WebContentsView panels (browser / markdown / diff).
  //   panelSync     — renderer pushes the full set of live panel surfaces with
  //                   their content rects + visibility; main reconciles views
  //                   (create/move/hide), coalesced to animation frames.
  //   panelDestroy  — renderer signals a panel surface left the store.
  //   browserNav    — renderer drives a browser view (back/forward/reload/url).
  //   browserState  — main pushes a browser view's nav state (address bar).
  //   browserGet    — renderer pulls a browser view's current state on mount.
  //   markdownPick  — renderer asks main to open a file-picker (palette action).
  panelSync: "panel:sync",
  panelDestroy: "panel:destroy",
  browserNav: "browser:nav",
  browserState: "browser:state",
  browserGet: "browser:get",
  markdownPick: "markdown:pick",
  // M7: config system (ConfigService owns ~/.config/cmux/cmux.json).
  //   configGet     — renderer pulls the current resolved config + path.
  //   configChanged — main pushes the resolved config on every reload.
  //   configSet     — renderer settings UI writes value by path (JSONC editor).
  //   configRemove  — renderer settings UI removes a key by path.
  //   configListThemes — settings theme picker pulls the ghostty catalog.
  //   settingsOpen  — open/focus the Settings window (palette / Ctrl+, / CLI).
  configGet: "config:get",
  configChanged: "config:changed",
  configSet: "config:set",
  configRemove: "config:remove",
  configListThemes: "config:list-themes",
  settingsOpen: "settings:open",
  /** main → settings window: navigate to a section (re-open with a target). */
  settingsSection: "settings:section",
  // M7: renderer → main event lifecycle emit (single model-lifecycle path so
  // UI, keyboard, palette, and CLI/socket mutations all reach the event bus).
  eventsEmit: "events:emit",
  // M8: renderer → main "open a new peer window" (Ctrl+Shift+N / palette).
  windowNew: "window:new",
  // M9: right-sidebar Dock config (panels + default), read from dock.json.
  dockGet: "dock:get",
  // M9: file explorer — lazy directory reads + scoped fs.watch refresh.
  //   fsReadDir  — renderer requests one directory's entries (invoke).
  //   fsWatch    — renderer sets the window's watched-dir set (expanded dirs).
  //   fsChanged  — main pushes when a watched dir changes (renderer refetches).
  fsReadDir: "fs:read-dir",
  fsWatch: "fs:watch",
  fsChanged: "fs:changed",
  // M9: task manager / `cmux-win top` — per-surface process snapshot + kill.
  topGet: "top:get",
  topKill: "top:kill",
  // M9: feed — chronological agent-event stream (main broadcasts, renderer rings).
  feedEvent: "feed:event",
  feedGet: "feed:get",
  // M9: saved layouts — capture/apply named workspace shapes (palette + CLI).
  layoutSave: "layout:save",
  layoutList: "layout:list",
  layoutOpen: "layout:open",
} as const;

// ---------------------------------------------------------------------------
// M9: panel parity (file explorer, task manager, dock, feed, saved layouts)
// ---------------------------------------------------------------------------

/** Right-sidebar Dock config (subset of cmux dock.json): panel order + default. */
export interface DockConfig {
  /** Ordered panel ids the right sidebar exposes as tabs. */
  panels: string[];
  /** Panel id shown first when the sidebar opens. */
  defaultPanel: string;
}

/** One directory entry for the file-explorer lazy tree. */
export interface FsEntry {
  name: string;
  isDir: boolean;
}

/** Reply to a file-explorer directory read. */
export interface FsReadDirResult {
  path: string;
  entries: FsEntry[];
  error?: string;
}

/** main → renderer: a watched directory changed (refetch its children). */
export interface FsChangedEvent {
  dir: string;
}

/** One process node in a task-manager / `top` snapshot (recursive tree). */
export interface TopProcess {
  pid: number;
  ppid: number;
  name: string;
  cpuPercent: number;
  memoryBytes: number;
  children: TopProcess[];
}

/** One surface's process subtree (rooted at its shell pid). */
export interface TopSurface {
  surfaceId: string;
  workspaceId: string;
  title: string;
  shell: string;
  rootPid: number | null;
  cpuPercent: number;
  memoryBytes: number;
  processCount: number;
  processes: TopProcess[];
}

/** One workspace's surfaces in a top snapshot. */
export interface TopWorkspace {
  workspaceId: string;
  title: string;
  surfaces: TopSurface[];
}

/** The whole task-manager / `top` snapshot. */
export interface TopSnapshot {
  /** ISO8601 sample time. */
  sampledAt: string;
  workspaces: TopWorkspace[];
  totals: { cpuPercent: number; memoryBytes: number; processCount: number };
}

/** Kill request: a whole surface (tree-kill via SessionHost) or one child pid. */
export interface TopKillCommand {
  surfaceId?: string;
  pid?: number;
}

/** One feed entry (agent hook events, approvals, notifications). Newest-first UI. */
export interface FeedItem {
  id: string;
  /** epoch ms. */
  ts: number;
  /** Coarse kind: "hook" | "approval" | "notification" | "status". */
  kind: "hook" | "approval" | "notification" | "status";
  agentId: string | null;
  agentName: string | null;
  title: string;
  body: string | null;
  surfaceId: string | null;
  workspaceId: string | null;
  /** Needs a human response (approval-awaiting) → Respond button. */
  actionable: boolean;
}

/** A saved layout's summary row (for `layout list` / the open palette). */
export interface SavedLayoutInfo {
  name: string;
  description: string | null;
  paneCount: number;
  surfaceCount: number;
}

/** Result of a layout save / open. */
export interface LayoutMutationResult {
  ok: boolean;
  name?: string;
  workspaceId?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// M7: config system + settings + events
// ---------------------------------------------------------------------------

/** The resolved config + provenance the renderer mirrors. */
export interface ConfigStatePayload {
  /** Absolute path to the cmux.json the app owns. */
  configPath: string;
  /** Resolved config (defaults applied). */
  config: CmuxWinConfig;
  /** Effective shortcut conflicts detected in the current bindings. */
  shortcutConflicts: BindingConflict[];
}

/** Result of a config write (set/remove) requested by the settings UI. */
export interface ConfigWriteResult {
  ok: boolean;
  error?: string;
}

/** A renderer-emitted model-lifecycle event routed into the control event bus. */
export interface LifecycleEventInput {
  name: string;
  category: string;
  workspaceId?: string | null;
  surfaceId?: string | null;
  paneId?: string | null;
  payload?: Record<string, JsonValue>;
}

// ---------------------------------------------------------------------------
// M6: composited panels (WebContentsView, owned by main's PanelService)
// ---------------------------------------------------------------------------

/** The non-terminal surface kinds hosted by a native WebContentsView. */
export type PanelKind = "browser" | "markdown" | "diff";

/** A pane's content rect in window (CSS-px == DIP) coordinates. */
export interface PanelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One live panel surface in the renderer's current layout. */
export interface PanelSyncItem {
  surfaceId: string;
  kind: PanelKind;
  /** Browser initial URL (consumed once at view creation). */
  url?: string | null;
  /** Markdown file path / diff working directory (consumed at view creation). */
  filePath?: string | null;
  /** Content rect the WebContentsView is positioned to. */
  rect: PanelRect;
  /** Whether the pane is in the active workspace (else the view is hidden). */
  visible: boolean;
}

/** Browser view navigation actions the renderer chrome drives. */
export type BrowserNavAction = "back" | "forward" | "reload" | "stop" | "loadURL" | "focus";

/** renderer -> main browser navigation command. */
export interface BrowserNavCommand {
  surfaceId: string;
  action: BrowserNavAction;
  /** Target URL for `loadURL` (address-bar submit / same-pane navigation). */
  url?: string;
}

/** main -> renderer browser nav-state push (drives the address bar chrome). */
export interface BrowserSurfaceState {
  surfaceId: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** data:/http(s) favicon URL discovered on the page, or null. */
  favicon: string | null;
  /** True when the committed URL is https. */
  secure: boolean;
}

// ---------------------------------------------------------------------------
// M5: agent runtime state (owned by main's AgentService)
// ---------------------------------------------------------------------------

/** Merged agent status for a surface (hook > detector > activity). */
export type AgentStatus = "running" | "awaiting-input" | "idle";

/** A critical action the detector flagged on a surface's output. */
export interface AgentCriticalInfo {
  action: string;
  riskLevel: "review" | "critical";
}

/** Per-surface agent state pushed to the renderer. */
export interface AgentSurfaceState {
  surfaceId: string;
  /** Catalog id (`claude`/`codex`/`pi`/…) or null when unidentified. */
  agentId: string | null;
  /** Display label ("Claude Code") or null. */
  agentName: string | null;
  status: AgentStatus;
  lastCritical: AgentCriticalInfo | null;
  /** Active agent session id (from a SessionStart hook) or null — persisted to
   *  the session snapshot so a restored surface can re-run its resume command. */
  sessionId: string | null;
  /** Native resume command line for `sessionId` (null when no session bound). */
  resumeCommand: string | null;
  /** The Claude chat open in this pane, read from Claude's own session files. */
  chat?: { sessionId: string; cwd: string; configDir: string | null } | null;
  /** The Codex chat open in this pane, from Codex's rollout files (restart resumes it). */
  codexChat?: { sessionId: string; cwd: string; configDir: string | null } | null;
  /** Limit failover: which account the chat moved to and why, or when it continues. */
  note?: string | null;
  /** AI messages (`send --submit`) held until the owner finishes typing in this pane. */
  waitingMessages?: number;
  /** A shell command (not an agent) is running in this pane (OSC 133 C until the next prompt). */
  command?: boolean;
  /** The pane's Claude was put to sleep to free RAM (pane-sleep.ts); null/absent = awake. */
  sleeping?: PaneSleepInfo | null;
}

/** A sleeping pane: where it belongs and the line that brings its chat back. */
export interface PaneSleepInfo {
  /** When it went to sleep (ms epoch). */
  at: number;
  section: string;
  pane: string;
  account: string | null;
  resumeLine: string;
  chat: { sessionId: string; cwd: string; configDir: string | null };
}

/** Per-workspace roll-up (the most attention-worthy surface's agent). */
export interface AgentWorkspaceState {
  agentId: string | null;
  agentName: string | null;
  status: AgentStatus;
}

/** The whole agent state view (mirror of main's per-surface map). */
export interface AgentStateView {
  surfaces: Record<string, AgentSurfaceState>;
  workspaces: Record<string, AgentWorkspaceState>;
}

/** One resumable agent session for the palette's "Resume agent session…" flow. */
export interface AgentSessionEntry {
  id: string;
  agent: string;
  sessionId: string;
  title: string;
  preview: string | null;
  cwd: string | null;
  /** Age in ms since last modified (for the "3m ago" label). */
  ageMs: number;
  /** Native resume argv joined into a command line (typed into a new surface). */
  resumeCommand: string;
}

// ---------------------------------------------------------------------------
// M4: WSL2 — the shell catalog powering the new-workspace shell picker.
// ---------------------------------------------------------------------------

/**
 * One shell the "+" button / command palette can create a workspace with:
 * a resolved native shell (win32) or a WSL distro. On Linux dev only the
 * "auto" native entry plus fake distros (CWINMUX_FAKE_WSL_DISTROS) appear.
 */
export interface ShellCatalogEntry {
  /** Stable id for menu/palette keys (e.g. "native:pwsh", "wsl:Ubuntu"). */
  id: string;
  /** Human label ("PowerShell 7", "Ubuntu (WSL)"). */
  label: string;
  /** The shell request the spawn should carry. */
  shell: ShellRequest;
  /** Distro name when `shell === "wsl"`. */
  distro?: string;
  kind: "native" | "wsl";
}

// ---------------------------------------------------------------------------
// M3b: sidebar metadata (from @cmux-win/metadata's MetadataHub, owned by main)
// ---------------------------------------------------------------------------

/** main -> renderer metadata push for one workspace (keyed by workspaceId). */
export interface MetadataUpdate {
  workspaceId: string;
  snapshot: MetadataSnapshot;
}

// ---------------------------------------------------------------------------
// M3b: session restore payload (main loads it from @cmux-win/session-store)
// ---------------------------------------------------------------------------

/** The snapshot main hands the renderer to rebuild the previous session. */
export interface RestorePayload {
  snapshot: SessionSnapshot;
  /** True when the previous run crashed (lock left behind) — still restored. */
  unclean: boolean;
}

/**
 * A shell request from the renderer. `"auto"` means "let main pick the platform
 * default" (win32: resolved default shell — pwsh 7 → 5.1 → cmd; linux: posix).
 */
export type ShellRequest = ShellKind | "auto";

/**
 * What the renderer supplies when spawning a surface. The renderer owns the
 * SurfaceId and names a shell (usually `"auto"`); the main process resolves the
 * concrete executable (Store-alias-safe) and applies shell-integration args/env.
 */
export type RendererSpawnSpec = Pick<SpawnSpec, "surfaceId" | "cols" | "rows" | "cwd" | "distro"> & {
  profile?: DianaProfile;
  shell: ShellRequest;
  /**
   * Owning workspace (`workspace:<n>`), stamped into the spawn env as
   * CMUX_WORKSPACE_ID / CWINMUX_WORKSPACE_ID so CLI caller-context works
   * (the surface id itself is stamped by packages/pty's identity lib).
   */
  workspaceId?: string;
};

export interface SpawnResult {
  windowsPty?: { backend: "conpty"; buildNumber: number };
  pid: number;
  /** Concrete shell kind main resolved for this surface (sidebar metadata). */
  shell: ShellKind;
  /** Home-collapsed working directory of the spawned surface (sidebar metadata). */
  cwd: string;
}

/** main -> renderer output event. */
export interface TermDataEvent {
  surfaceId: SurfaceId;
  data: string;
}

/** main -> renderer exit event. */
export interface TermExitEvent {
  surfaceId: SurfaceId;
  exitCode: number;
}

/** main -> renderer window/tab title change (OSC 0/2), throttled in main. */
export interface TermTitleEvent {
  surfaceId: SurfaceId;
  title: string;
}

/** main -> renderer FinalTerm prompt/command mark (OSC 133). */
export interface TermPromptMarkEvent {
  surfaceId: SurfaceId;
  mark: PromptMark;
  exitCode?: number;
}

/** main -> renderer desktop notification (OSC 9/777/99). */
export interface TermNotificationEvent {
  surfaceId: SurfaceId;
  source: OscNotificationSource;
  title: string | null;
  body: string;
}

/** A stored OSC terminal event with a capture timestamp (test hook). */
export type StoredOscEvent = OscTerminalEvent & { ts: number };

// ---------------------------------------------------------------------------
// M2p2: control-plane facade bridge (main <-> renderer store)
// ---------------------------------------------------------------------------

/**
 * Renderer-store operations the control facade can invoke. The workspace /
 * split state lives in the renderer's zustand store, so the main-process
 * AppFacade bridges each control-socket command to one of these ops and the
 * renderer answers with plain-JSON snapshots.
 */
export type ControlBridgeOp =
  | "snapshot"
  | "workspace.create"
  | "workspace.select"
  | "workspace.close"
  // Put the workspaces in this order (`reorder-workspace(s)`), via the sidebar's reorder path.
  | "workspace.reorder"
  | "surface.create"
  | "surface.focus"
  | "surface.close"
  // M6: create a browser/markdown/diff panel surface (split or new workspace).
  | "panel.create"
  // M8: split a workspace's focused pane into a new terminal surface in a given
  // orientation (the "new-split" primitive claude-teams uses for teammates).
  | "layout.split"
  // Label a pane with the account `cmux-win delegate` started in it.
  | "surface.present"
  // Name a pane (`cmux-win rename-tab`).
  | "surface.rename"
  // A terminal pane's visible screen as plain text (`send --submit` checks its Enter landed).
  | "surface.screen"
  | "surface.sleepInfo"
  // M9 saved layouts: capture a workspace's split tree + surface kinds/cwds, and
  // apply a captured shape into a brand-new workspace (spawns shells at cwds).
  | "workspace.captureLayout"
  | "workspace.applyLayout";

/** main -> renderer bridge request (correlation by `id`). */
export interface ControlBridgeRequest {
  id: number;
  op: ControlBridgeOp;
  args: Record<string, unknown>;
}

/** renderer -> main bridge response. */
export interface ControlBridgeResponse {
  id: number;
  ok: boolean;
  /** Plain-JSON op result when ok. */
  result?: unknown;
  /** Error message when !ok. */
  error?: string;
}

/** One surface row in a bridge snapshot (ids are the store's `surface:<n>`). */
export interface BridgeSurfaceRow {
  id: string;
  index: number;
  title: string | null;
  shell: string;
  cwd: string | null;
  pid: number | null;
  focused: boolean;
  /** M6: surface kind ("terminal" | "browser" | "markdown" | "diff"). */
  kind: string;
  /** M6: browser committed URL (null for non-browser surfaces). */
  url: string | null;
}

/** One workspace row in a bridge snapshot (ids are the store's `workspace:<n>`). */
export interface BridgeWorkspaceRow {
  id: string;
  index: number;
  title: string;
  customTitle: string | null;
  selected: boolean;
  focusedSurfaceId: string;
  currentDirectory: string | null;
  surfaces: BridgeSurfaceRow[];
}

/** The renderer store snapshot the facade builds wire payloads from. */
export interface BridgeSnapshot {
  activeWorkspaceId: string;
  workspaces: BridgeWorkspaceRow[];
}

/**
 * Resolved appearance payload sent to the renderer. Main computes the xterm
 * ITheme and CSS custom properties (the ghostty-theme package touches node:fs,
 * so it never runs in the sandboxed renderer) and ships plain objects.
 */
export interface ThemePayload {
  appearance: Appearance;
  xtermTheme: XtermTheme;
  cssVars: Record<string, string>;
}

// ---------------------------------------------------------------------------
// M3a: notification state machine bridge (main owns the store; renderer views)
// ---------------------------------------------------------------------------

/** The renderer's focus picture, pushed to main to drive suppression/withdraw.
 *  (Window focus is owned by main via BrowserWindow focus/blur events.) */
export interface NotifFocusPush {
  activeWorkspaceId: string | null;
  /** Focused surface id per workspace id. */
  focusedSurfaceByWorkspace: Record<string, string | undefined>;
}

/** Renderer-driven notification mutations (the store lives in main). */
export type NotifAction =
  | { type: "markRead"; id: string }
  | { type: "markAllRead" }
  | { type: "markReadForWorkspace"; workspaceId: string }
  | { type: "markReadForSurface"; workspaceId: string; surfaceId: string | null }
  | { type: "dismiss"; id: string }
  | { type: "clear" }
  | { type: "jumpToLatestUnread" }
  | { type: "jumpToOldestUnread" }
  | { type: "markOldestUnreadAndJumpNext" };

/** Reply to a NotifAction: the fresh view + an optional navigation target. */
export interface NotifActionResult {
  view: NotificationView;
  jump?: JumpTarget | null;
}

/** What a terminal paste should insert: text, or file paths (copied files / saved image). */
export type ClipboardPaste =
  | { kind: "text"; text: string }
  | { kind: "paths"; paths: string[] }
  | { kind: "none" };

/**
 * The surface API exposed on `window.cwinmux` by the preload bridge.
 * on* methods return an unsubscribe function.
 */
export interface CmuxWinApi {
  getDianaContext(): Promise<DianaContext>;
  saveDianaProfiles(profiles: DianaProfile[]): Promise<DianaProfile[]>;
  pickDirectory(): Promise<string | null>;
  getDianaUsage(profile: DianaProfile): Promise<DianaUsage>;
  /** The Claude account new work should use (limits, same rule as `cmux-win delegate`). */
  pickDianaAccount(): Promise<DianaProfile | null>;
  /** Read the OS clipboard for a terminal paste (image saved to a temp file). */
  readClipboard(): Promise<ClipboardPaste>;
  /** Image tray: save image bytes (a picture dragged from a browser) and return its path. */
  saveImage(bytes: Uint8Array, mime: string): Promise<string>;
  /** Image tray: a small data-URL preview of an image file, or null. */
  imageThumb(path: string): Promise<string | null>;
  /** Absolute filesystem path of a dropped File ("" when it has none). */
  pathForFile(file: File): string;
  readonly platform: NodeJS.Platform;
  spawn(spec: RendererSpawnSpec): Promise<SpawnResult>;
  write(surfaceId: SurfaceId, data: string): void;
  resize(surfaceId: SurfaceId, cols: number, rows: number): void;
  kill(surfaceId: SurfaceId): void;
  onData(cb: (event: TermDataEvent) => void): () => void;
  onExit(cb: (event: TermExitEvent) => void): () => void;
  onTitle(cb: (event: TermTitleEvent) => void): () => void;
  onPromptMark(cb: (event: TermPromptMarkEvent) => void): () => void;
  onNotification(cb: (event: TermNotificationEvent) => void): () => void;
  /** Test/e2e hook: last N OSC events observed for a surface, oldest-first. */
  getOscEvents(surfaceId: SurfaceId): Promise<StoredOscEvent[]>;
  /** Open a URL (from the web-links addon) in the OS default browser. */
  openExternal(url: string): void;
  /** Current resolved theme (also pushed on system-scheme change). */
  getTheme(): Promise<ThemePayload>;
  onTheme(cb: (payload: ThemePayload) => void): () => void;
  /** M2p2: control facade bridge — main asks, the renderer store answers. */
  onControlRequest(cb: (request: ControlBridgeRequest) => void): () => void;
  controlRespond(response: ControlBridgeResponse): void;
  // M3a: notifications.
  /** Current notification view (for a late-mounting renderer). */
  getNotifications(): Promise<NotificationView>;
  /** Subscribe to notification-view pushes (any store change). */
  onNotifications(cb: (view: NotificationView) => void): () => void;
  /** Run a notification mutation in main; resolves with the fresh view. */
  notifyAction(action: NotifAction): Promise<NotifActionResult>;
  /** Push the renderer's focus picture to main (drives suppression/withdraw). */
  pushNotifFocus(focus: NotifFocusPush): void;
  // M3b: sidebar metadata.
  /** Subscribe to per-workspace metadata pushes (git/PR/ports/cwd). */
  onMetadata(cb: (update: MetadataUpdate) => void): () => void;
  /** Current metadata for every tracked workspace (late-mounting renderer). */
  getMetadata(): Promise<Record<string, MetadataSnapshot>>;
  // M3b: session persistence + restore.
  /** Push a full session snapshot to main (main debounces + persists). */
  saveSession(snapshot: SessionSnapshot): void;
  /** Restore payload for this launch (null on first launch / disabled). */
  getRestore(): Promise<RestorePayload | null>;
  // M4: WSL2 shell catalog for the new-workspace shell picker.
  /** Available shells (native + WSL distros) for the "+"/palette picker. */
  getShellCatalog(): Promise<ShellCatalogEntry[]>;
  // M5: agents.
  /** Current agent state view (late-mounting renderer). */
  getAgentState(): Promise<AgentStateView>;
  /** Subscribe to agent-state pushes (per-surface status changes). */
  onAgentState(cb: (view: AgentStateView) => void): () => void;
  /** List resumable agent sessions for a working directory (resume palette). */
  listAgentSessions(cwd: string | null): Promise<AgentSessionEntry[]>;
  /** Watch this pane briefly and accept Claude's folder-trust prompt (restored chats). */
  answerTrust(surfaceId: string): void;
  sleepAction(surfaceId: string, action: "wake" | "shell"): void;
  switchAccount(surfaceId: string, account: string): Promise<string | null>;
  // M6: composited panels.
  /** Push the full set of live panel surfaces + rects (coalesced upstream). */
  syncPanels(items: PanelSyncItem[]): void;
  /** Signal that a panel surface left the store (main destroys its view). */
  destroyPanel(surfaceId: SurfaceId): void;
  /** Drive a browser view (back/forward/reload/stop/loadURL). */
  browserNavigate(command: BrowserNavCommand): void;
  /** Subscribe to browser nav-state pushes (address-bar chrome). */
  onBrowserState(cb: (state: BrowserSurfaceState) => void): () => void;
  /** Current browser nav state for a surface (late-mounting chrome). */
  getBrowserState(surfaceId: SurfaceId): Promise<BrowserSurfaceState | null>;
  /** Open a native file picker for the "Open Markdown File…" palette action. */
  pickMarkdownFile(): Promise<string | null>;
  // M7: config system.
  /** Current resolved config + path (late-mounting renderer / settings window). */
  getConfig(): Promise<ConfigStatePayload>;
  /** Subscribe to resolved-config pushes (fired on every reload). */
  onConfig(cb: (payload: ConfigStatePayload) => void): () => void;
  /** Write a value by config path through the JSONC editor (single mutation path). */
  setConfig(path: string[], value: JsonValue): Promise<ConfigWriteResult>;
  /** Remove a key by config path through the JSONC editor. */
  removeConfig(path: string[]): Promise<ConfigWriteResult>;
  /** The bundled ghostty theme catalog for the settings theme picker. */
  listThemes(): Promise<ThemeCatalogEntry[]>;
  /** Open (or focus) the Settings window at an optional section. */
  openSettings(section?: string): void;
  /** Settings window only: subscribe to section-navigation requests from main. */
  onSettingsSection(cb: (section: string | null) => void): () => void;
  // M7: emit a model-lifecycle event into the control event bus.
  emitEvent(event: LifecycleEventInput): void;
  // M8: open a new peer app window.
  newWindow(): void;
  // M9: right-sidebar Dock config (panel order + default panel).
  getDockConfig(): Promise<DockConfig>;
  // M9: file explorer.
  /** Read one directory's entries (lazy tree expansion). */
  readDir(path: string): Promise<FsReadDirResult>;
  /** Set this window's watched-dir set (the currently-expanded dirs). */
  watchDirs(dirs: string[]): void;
  /** Subscribe to watched-directory change pushes. */
  onFsChanged(cb: (event: FsChangedEvent) => void): () => void;
  // M9: task manager / top.
  /** Current per-surface process snapshot (task manager poll + `cmux-win top`). */
  getTop(): Promise<TopSnapshot>;
  /** Kill a whole surface's tree (surfaceId) or one child pid. */
  killTop(command: TopKillCommand): Promise<{ ok: boolean }>;
  // M9: feed.
  /** Subscribe to agent-event feed pushes (hook/approval/notification/status). */
  onFeed(cb: (item: FeedItem) => void): () => void;
  /** Current feed ring (late-mounting renderer). */
  getFeed(): Promise<FeedItem[]>;
  // M9: saved layouts.
  /** Save the current (or given) workspace's shape under a name. */
  layoutSave(name: string, workspaceId?: string): Promise<LayoutMutationResult>;
  /** List saved layouts (for the "Open Layout…" palette). */
  layoutList(): Promise<SavedLayoutInfo[]>;
  /** Apply a saved layout into a new workspace. */
  layoutOpen(name: string): Promise<LayoutMutationResult>;
}

declare global {
  interface Window {
    cwinmux: CmuxWinApi;
  }
}
