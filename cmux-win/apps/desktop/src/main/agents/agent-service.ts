/**
 * AgentService — the main-process owner of cmux-win's agent framework (M5),
 * built on the pure `@cmux-win/agents` package (WIRING.md is the contract).
 *
 * Responsibilities:
 *   1. Runtime detection: one AgentDetector per surface + one shared
 *      ActivityMonitor, fed from the PTY output tap in the terminal IPC (the
 *      same hot path as OscEventHub — allocation-light, observe-only). Produces
 *      a per-surface {agentId, status, lastCritical} merged from three signals
 *      (hook > detector > activity) and coalesced to the renderer on 100ms.
 *   2. Hook bridge intake: the `agent.hook` control method the generated
 *      bridge posts to. Routed per WIRING's HookPayloadKind table → status +
 *      notifications (ring/toast) + session binding + raw-OSC suppression.
 *   3. Hooks setup verbs: `agent.hooks.{setup,uninstall,status}` control
 *      methods that run the pure planner/applier + materialize the bridge. Home
 *      is injectable (CLI-provided `home` param, or CWINMUX_AGENT_HOME) so the
 *      e2e can drive a REAL install against a sandboxed HOME.
 *   4. Resume UI feed: `agent:sessions` renderer IPC reads the Claude/Codex
 *      transcript index for a cwd (throttled cache).
 *
 * Status semantics (WIRING §1/§4): hooks are authoritative while fresh (TTL);
 * otherwise the detector/activity fallback drives display. Awaiting-input and
 * turn-complete raise notifications (the notification store's ring/badge is the
 * cmux "needs attention" surface).
 */
import { ipcMain } from "electron";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, delimiter } from "node:path";
import {
  AgentDetector,
  ActivityMonitor,
  agentById,
  agentDisplayToSlug,
  applyInstall,
  applyRemove,
  defaultBridgeInstallPath,
  generateBridgeScript,
  generateBridgeCmdShim,
  generateBridgeShShim,
  bridgeCmdPath,
  bridgeShPath,
  hookCapableAgents,
  installBridge,
  planInstall,
  readAgentSessions,
  resolveHookFiles,
  AGENT_HOOK_METHOD,
  BRIDGE_MARKER,
  GENERATED_FILE_MARKER,
  type AgentEvent,
  type CriticalEvent,
  type HookPayloadKind,
  type InstallContext,
  type PlatformKind,
} from "@cmux-win/agents";
import { ok, err, type ControlServer, type JsonObject } from "@cmux-win/control-protocol";
import {
  Channels,
  type AgentCriticalInfo,
  type AgentSessionEntry,
  type AgentStateView,
  type AgentStatus,
  type AgentSurfaceState,
  type AgentWorkspaceState,
  type PaneSleepInfo,
} from "../../shared/ipc";
import type { NotificationService } from "../notifications/notification-service";
import { WorkingMarker } from "./working-marker";
import { transcriptPath, type ChatBinding, type CodexChat } from "./chat-binding";
import { accountDir } from "./limit-failover";
import { TranscriptWork, type PaneWork } from "./transcript-work";

const PUSH_COALESCE_MS = 100;
/** How long a hook-reported status stays authoritative over detector/activity. */
const HOOK_TTL_MS = 30_000;
/** Resume-session cache TTL (throttle transcript scans). */
const SESSIONS_TTL_MS = 3_000;

interface SurfaceRec {
  workspaceId: string | null;
  detector: AgentDetector;
  offs: Array<() => void>;
  // detector + TUI working-marker (runtime) signal
  runtimeStatus: AgentStatus;
  /** Sees the agent's own "esc to interrupt" in-progress marker. */
  marker: WorkingMarker;
  /** Drops `running` back to idle when the footer fallback stops repainting. */
  workingTimer: NodeJS.Timeout | null;
  runtimeAgentId: string | null;
  runtimeAgentName: string | null;
  // hook (authoritative) signal + freshness
  hookStatus: AgentStatus | null;
  hookAt: number;
  hookAgentId: string | null;
  hookAgentName: string | null;
  lastCritical: AgentCriticalInfo | null;
  /** A hook-integrated agent is live here → suppress raw OSC 9/777. */
  hookActive: boolean;
  /** Last-published effective status (transition detection). */
  publishedStatus: AgentStatus;
  /** Agent session id bound by a SessionStart hook (for resume-on-restore). */
  sessionId: string | null;
  /** Open questions and running subagents from the pane's Claude transcript. */
  work: PaneWork | null;
  /** When the shell started the command now running (OSC 133 C), or null at a prompt. */
  commandAt: number | null;
  /** Last time an agent showed itself here (title, footer, detector, hook). */
  agentSeenAt: number;
}

function nowMs(): number {
  return Date.now();
}

/** Priority for the per-workspace roll-up (attention first). */
function statusRank(s: AgentStatus): number {
  return s === "awaiting-input" ? 2 : s === "running" ? 1 : 0;
}

export class AgentService {
  private chatOf: ((surfaceId: string) => ChatBinding | null) | null = null;
  private codexOf: ((surfaceId: string) => CodexChat | null) | null = null;
  /** Short-lived output watchers (delegate answers the trust prompt). */
  private readonly taps = new Map<string, Set<(chunk: string) => void>>();
  private readonly surfaces = new Map<string, SurfaceRec>();
  private readonly notes = new Map<string, string>();
  private readonly sleeping = new Map<string, PaneSleepInfo>();
  /** AI messages (`send --submit`) waiting for the owner to finish typing, per pane. */
  private readonly waiting = new Map<string, number>();
  private readonly activity = new ActivityMonitor();
  /** Per pane: the transcript reader of the Claude chat open there. */
  private readonly readers = new Map<string, { key: string; work: TranscriptWork | null; retryAt: number }>();
  private home: string | null = null;
  private workTimer: NodeJS.Timeout | null = null;
  private pushTimer: NodeJS.Timeout | null = null;
  private sessionsCache: { key: string; at: number; entries: AgentSessionEntry[] } | null = null;
  private events: import("../events/event-service").EventService | null = null;
  private feedService: import("../panels/feed-service").FeedService | null = null;

  /** Wire the control event bus so agent status transitions publish events. */
  setEventService(events: import("../events/event-service").EventService): void {
    this.events = events;
  }

  /** M9: wire the Feed so each agent hook becomes a chronological feed item. */
  setFeedService(feed: import("../panels/feed-service").FeedService): void {
    this.feedService = feed;
  }

  constructor(
    private readonly broadcast: (channel: string, payload: unknown) => void,
    private readonly notifications: NotificationService | null,
    private readonly userDataDir: string,
  ) {
    // Shared ActivityMonitor callbacks dispatch by surface id.
    // Output volume only re-arms prompt detection. It does NOT mean "working":
    // opening an agent, scrolling or a repaint bursts output too. Working comes
    // from hooks or the agent's own in-progress marker (see working-marker.ts).
    this.activity.onActive((id) => {
      this.surfaces.get(id)?.detector.resetEmissionState(); // new burst = new turn
    });

    ipcMain.handle(Channels.agentGetState, () => this.view());
    ipcMain.handle(Channels.agentSessions, (_e, cwd: string | null) => this.listSessions(cwd));
  }

  // ── PTY tap (called from the terminal IPC) ───────────────────────────────

  /** Begin tracking a surface (spawn). Idempotent. */
  attachSurface(surfaceId: string, workspaceId: string | undefined): void {
    if (this.surfaces.has(surfaceId)) {
      const rec = this.surfaces.get(surfaceId)!;
      if (workspaceId) rec.workspaceId = workspaceId;
      return;
    }
    const detector = new AgentDetector();
    const rec: SurfaceRec = {
      workspaceId: workspaceId ?? null,
      detector,
      offs: [],
      runtimeStatus: "idle",
      marker: new WorkingMarker(),
      workingTimer: null,
      runtimeAgentId: null,
      runtimeAgentName: null,
      hookStatus: null,
      hookAt: 0,
      hookAgentId: null,
      hookAgentName: null,
      lastCritical: null,
      hookActive: false,
      publishedStatus: "idle",
      sessionId: null,
      work: null,
      commandAt: null,
      agentSeenAt: 0,
    };
    rec.offs.push(detector.onEvent((e) => this.onDetectorEvent(surfaceId, e)));
    rec.offs.push(detector.onCritical((c) => this.onDetectorCritical(surfaceId, c)));
    this.surfaces.set(surfaceId, rec);
    this.activity.start(surfaceId);
  }

  /**
   * M8 (claude-teams): mark a surface as running a known agent (a teammate the
   * team launcher just spawned), so the sidebar shows its agent + status per
   * pane immediately, without waiting for the detector to gate on a banner.
   * Recorded on the runtime signal (a real hook/detector event still overrides).
   */
  noteTeammate(surfaceId: string, workspaceId: string | undefined, agentId: string): void {
    this.attachSurface(surfaceId, workspaceId);
    const rec = this.surfaces.get(surfaceId);
    if (!rec) return;
    const entry = agentById(agentId);
    rec.runtimeAgentId = entry?.id ?? agentId;
    rec.runtimeAgentName = entry?.displayName ?? agentId;
    rec.marker.nudge(nowMs());
    this.markWorking(surfaceId, rec);
  }

  /** Feed one raw PTY chunk (observe-only; never mutates the stream). */
  feed(surfaceId: string, chunk: string): void {
    const taps = this.taps.get(surfaceId);
    if (taps) for (const fn of [...taps]) fn(chunk);
    const rec = this.surfaces.get(surfaceId);
    if (!rec) return;
    const before = rec.runtimeStatus;
    rec.detector.feed(chunk);
    this.activity.feed(surfaceId, Buffer.byteLength(chunk, "utf8"));
    // A prompt that appeared in this very chunk wins over the marker.
    const promptedNow = rec.runtimeStatus === "awaiting-input" && before !== "awaiting-input";
    const now = nowMs();
    const signal = rec.marker.feed(chunk, now);
    if (signal !== null) this.agentSeen(surfaceId, rec, now);
    if (signal === "working" && !promptedNow) this.markWorking(surfaceId, rec);
    else if (!rec.marker.working(now)) this.markIdle(surfaceId, rec);
  }

  /** The agent stopped (✳ / shell title, or the footer expired). Prompts stay. */
  private markIdle(surfaceId: string, rec: SurfaceRec): void {
    if (rec.workingTimer) clearTimeout(rec.workingTimer);
    rec.workingTimer = null;
    if (rec.runtimeStatus !== "running") return;
    rec.runtimeStatus = "idle";
    this.refreshWork(surfaceId, rec); // an answered tool must not flash as a question
    this.recompute(surfaceId);
  }

  /** A shell prompt mark (OSC 133): C = a command started, A/D = back at the prompt. */
  promptMark(surfaceId: string, mark: string): void {
    const rec = this.surfaces.get(surfaceId);
    if (!rec || (mark !== "C" && mark !== "A" && mark !== "D")) return;
    const next = mark === "C" ? nowMs() : null;
    if ((next === null) === (rec.commandAt === null)) return;
    rec.commandAt = next;
    this.schedulePush();
  }

  private agentSeen(surfaceId: string, rec: SurfaceRec, now = nowMs()): void {
    const wasCommand = this.commandRunning(surfaceId, rec);
    rec.agentSeenAt = now;
    if (wasCommand) this.schedulePush();
  }

  /** A shell command runs here and it is not an agent (claude itself is a command too). */
  private commandRunning(surfaceId: string, rec: SurfaceRec): boolean {
    return rec.commandAt !== null && rec.agentSeenAt < rec.commandAt && !this.chatOf?.(surfaceId);
  }

  /** Read Claude transcripts every `intervalMs` (questions and subagents, see transcript-work.ts). */
  watchTranscripts(home: string, intervalMs = 2_000): void {
    this.home = home;
    if (this.workTimer) return;
    this.workTimer = setInterval(() => {
      for (const [id, rec] of this.surfaces) if (this.refreshWork(id, rec)) this.recompute(id);
    }, intervalMs);
  }

  /** Bring `rec.work` up to date with the pane's chat; true when it changed. */
  private refreshWork(surfaceId: string, rec: SurfaceRec): boolean {
    const chat = this.home === null ? null : this.chatOf?.(surfaceId) ?? null;
    let next: PaneWork | null = null;
    if (chat) {
      const key = `${chat.configDir}|${chat.sessionId}|${chat.pid}`;
      let reader = this.readers.get(surfaceId);
      // A fresh chat has no transcript until its first message: look again every 10 s, not every poll.
      if (reader?.key !== key || (reader.work === null && nowMs() >= reader.retryAt)) {
        const file = transcriptPath(accountDir(chat.configDir, this.home!), chat.sessionId, chat.cwd);
        reader = { key, work: file ? new TranscriptWork(file, (chat.startedAt ?? nowMs()) - 5_000) : null, retryAt: nowMs() + 10_000 };
        this.readers.set(surfaceId, reader);
      }
      if (reader.work) {
        reader.work.read();
        next = reader.work.state();
      }
    } else {
      this.readers.delete(surfaceId);
    }
    const same = next === null ? rec.work === null : rec.work !== null && rec.work.asking === next.asking && rec.work.agents === next.agents;
    rec.work = next;
    return !same;
  }

  /** The agent says it is working: running until the marker says it stopped. */
  private markWorking(surfaceId: string, rec: SurfaceRec): void {
    this.scheduleMarkerExpiry(surfaceId, rec);
    if (rec.runtimeStatus !== "running") {
      rec.runtimeStatus = "running";
      this.refreshWork(surfaceId, rec); // an answered question turns from blue at once
      this.recompute(surfaceId);
    }
  }

  /** Only the footer fallback expires by itself; a title state lasts until the next title. */
  private scheduleMarkerExpiry(surfaceId: string, rec: SurfaceRec): void {
    if (rec.workingTimer) clearTimeout(rec.workingTimer);
    rec.workingTimer = null;
    const ms = rec.marker.expiresIn(nowMs());
    if (ms === null) return;
    rec.workingTimer = setTimeout(() => {
      rec.workingTimer = null;
      if (!rec.marker.working(nowMs())) this.markIdle(surfaceId, rec);
      else this.scheduleMarkerExpiry(surfaceId, rec);
    }, ms + 1);
  }

  /** Stop tracking a surface (exit). */
  detachSurface(surfaceId: string): void {
    const rec = this.surfaces.get(surfaceId);
    if (!rec) return;
    for (const off of rec.offs) off();
    if (rec.workingTimer) clearTimeout(rec.workingTimer);
    this.activity.stop(surfaceId);
    this.surfaces.delete(surfaceId);
    this.readers.delete(surfaceId);
    this.notes.delete(surfaceId);
    this.sleeping.delete(surfaceId);
    this.waiting.delete(surfaceId);
    this.schedulePush();
  }

  /** Whether raw OSC 9/777 notifications on this surface should be dropped
   *  (a hook-integrated agent is authoritative here). WIRING §2. */
  shouldSuppressOsc(surfaceId: string): boolean {
    return this.surfaces.get(surfaceId)?.hookActive === true;
  }

  // ── detector/activity handlers ────────────────────────────────────────────

  private onDetectorEvent(surfaceId: string, e: AgentEvent): void {
    const rec = this.surfaces.get(surfaceId);
    if (!rec) return;
    rec.runtimeAgentName = e.agent;
    rec.runtimeAgentId = agentDisplayToSlug(e.agent) ?? rec.runtimeAgentId;
    this.agentSeen(surfaceId, rec);
    switch (e.status) {
      case "running":
        // Banner/start text is not a turn in progress; the marker decides.
        break;
      case "awaiting_input":
        rec.runtimeStatus = "awaiting-input";
        break;
      case "waiting":
      case "complete":
        // The footer ("shift+tab to cycle") stays visible mid-turn: only go
        // idle once the in-progress marker has stopped repainting.
        if (!rec.marker.working(nowMs())) rec.runtimeStatus = "idle";
        break;
    }
    this.recompute(surfaceId);
  }

  private onDetectorCritical(surfaceId: string, c: CriticalEvent): void {
    const rec = this.surfaces.get(surfaceId);
    if (!rec) return;
    rec.lastCritical = { action: c.action, riskLevel: c.riskLevel };
    this.schedulePush();
  }

  // ── hook intake (agent.hook control method) ───────────────────────────────

  registerSocketMethods(server: ControlServer): void {
    server.register(AGENT_HOOK_METHOD, (params) => this.handleHook(params));
    server.register("agent.hooks.setup", (params) => this.hooksSetup(params));
    server.register("agent.hooks.uninstall", (params) => this.hooksUninstall(params));
    server.register("agent.hooks.status", (params) => this.hooksStatus(params));
  }

  private handleHook(params: JsonObject) {
    const agentId = typeof params["agent"] === "string" ? params["agent"] : "unknown";
    const eventName = typeof params["event"] === "string" ? params["event"] : "";
    const surfaceId = typeof params["surfaceId"] === "string" ? params["surfaceId"] : null;
    const workspaceId = typeof params["workspaceId"] === "string" ? params["workspaceId"] : null;
    const payload =
      typeof params["payload"] === "object" && params["payload"] !== null
        ? (params["payload"] as JsonObject)
        : {};

    const entry = agentById(agentId);
    const kind = this.payloadKind(agentId, eventName);
    const displayName = entry?.displayName ?? agentId;

    // M9 Feed: every hook becomes a chronological feed item (approval-request is
    // actionable → Respond button). Emitted for any hook with an event name.
    if (eventName) {
      const actionable = kind === "approval-request";
      this.feedService?.push({
        kind: actionable ? "approval" : kind === "notification" ? "notification" : "hook",
        agentId: entry?.id ?? agentId,
        agentName: displayName,
        title: actionable
          ? `${displayName} needs approval`
          : `${displayName} · ${eventName}`,
        body: this.notificationBody(payload),
        surfaceId,
        workspaceId,
        actionable,
      });
    }

    if (surfaceId === null) {
      // A hook with no surface context (e.g. a global agent) still yields a
      // toast so the user isn't blind — attributed to the active workspace.
      this.routeHookNoSurface(kind, displayName, payload, workspaceId);
      return ok({ routed: true, kind: kind ?? "unknown" });
    }

    // Ensure we track this surface even if the hook beat the PTY-spawn tap.
    if (!this.surfaces.has(surfaceId)) this.attachSurface(surfaceId, workspaceId ?? undefined);
    const rec = this.surfaces.get(surfaceId)!;
    if (workspaceId) rec.workspaceId = workspaceId;
    rec.hookActive = true;
    rec.agentSeenAt = nowMs();
    rec.hookAgentId = agentId;
    rec.hookAgentName = displayName;

    switch (kind) {
      case "session-start": {
        // Bind the session id to the surface for resume + auto-title. Claude/
        // Codex use `session_id`; some agents use `id`.
        const sid = payload["session_id"] ?? payload["sessionId"] ?? payload["id"];
        if (typeof sid === "string" && sid.trim()) rec.sessionId = sid.trim();
        break;
      }
      case "prompt-submit":
        rec.hookStatus = "running";
        rec.hookAt = nowMs();
        break;
      case "subagent-stop":
        // A subagent finished; the main agent is still working (owner 2026-12-07).
        break;
      case "stop": {
        rec.hookStatus = "idle";
        rec.hookAt = nowMs();
        const title = this.finishedTitle(displayName, payload);
        this.notify(surfaceId, rec.workspaceId, title, `${displayName} finished this turn`);
        break;
      }
      case "approval-request":
        rec.hookStatus = "awaiting-input";
        rec.hookAt = nowMs();
        // The "needs input" notification is raised by the transition handler.
        break;
      case "approval-response":
        rec.hookStatus = "running";
        rec.hookAt = nowMs();
        break;
      case "notification": {
        // Claude PushNotification rides PostToolUse: mirror the tool's decision
        // (skip only when it reports user_present / config_off). WIRING §2.
        if (!this.pushSuppressed(payload)) {
          const body = this.notificationBody(payload) ?? `${displayName} notification`;
          this.notify(surfaceId, rec.workspaceId, displayName, body);
        }
        break;
      }
      case "session-end":
        rec.hookStatus = "idle";
        rec.hookAt = nowMs();
        break;
      case "pre-tool-use":
      case "post-tool-use":
      default:
        // Telemetry only — no status change, no ring.
        break;
    }
    this.recompute(surfaceId);
    return ok({ routed: true, kind: kind ?? "unknown", surface_id: surfaceId });
  }

  private routeHookNoSurface(
    kind: HookPayloadKind | null,
    displayName: string,
    payload: JsonObject,
    workspaceId: string | null,
  ): void {
    if (kind === "stop") {
      this.notify(null, workspaceId, this.finishedTitle(displayName, payload), `${displayName} finished this turn`);
    } else if (kind === "approval-request") {
      this.notify(null, workspaceId, `${displayName} needs input`, "Waiting for your response");
    } else if (kind === "notification" && !this.pushSuppressed(payload)) {
      this.notify(null, workspaceId, displayName, this.notificationBody(payload) ?? "Notification");
    }
  }

  private payloadKind(agentId: string, eventName: string): HookPayloadKind | null {
    const entry = agentById(agentId);
    const ev = entry?.hookConfig?.events.find((e) => e.name === eventName);
    return ev?.payloadKind ?? null;
  }

  /** Mirror cmux's PushNotification suppression: skip user_present/config_off. */
  private pushSuppressed(payload: JsonObject): boolean {
    const tr = payload["tool_response"];
    if (typeof tr === "object" && tr !== null) {
      const reason = (tr as JsonObject)["disabledReason"];
      if (reason === "user_present" || reason === "config_off") return true;
    }
    return false;
  }

  private notificationBody(payload: JsonObject): string | null {
    for (const key of ["message", "body", "text", "summary"]) {
      const v = payload[key];
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 240);
    }
    const tr = payload["tool_response"];
    if (typeof tr === "object" && tr !== null) {
      const msg = (tr as JsonObject)["message"];
      if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 240);
    }
    return null;
  }

  /** Turn-complete title: payload field, else last transcript prompt, else name. */
  private finishedTitle(displayName: string, payload: JsonObject): string {
    for (const key of ["title", "summary", "last_message", "message"]) {
      const v = payload[key];
      if (typeof v === "string" && v.trim()) return `${displayName}: ${v.trim().slice(0, 80)}`;
    }
    const path = payload["transcript_path"];
    if (typeof path === "string") {
      const t = this.tailTranscriptTitle(path);
      if (t) return `${displayName}: ${t.slice(0, 80)}`;
    }
    return `${displayName} finished`;
  }

  /** Best-effort: last user/assistant text line from a Claude .jsonl transcript. */
  private tailTranscriptTitle(path: string): string | null {
    try {
      const size = statSync(path).size;
      const cap = 32 * 1024;
      const raw =
        size <= cap
          ? readFileSync(path, "utf8")
          : readFileSync(path, "utf8").slice(-cap);
      const lines = raw.split("\n");
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const t = lines[i]!.trim();
        if (!t) continue;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(t) as Record<string, unknown>;
        } catch {
          continue;
        }
        const message = obj["message"] as Record<string, unknown> | undefined;
        const content = message?.["content"];
        if (typeof content === "string" && content.trim()) {
          return content.trim().replace(/\s+/g, " ");
        }
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part && typeof part === "object" && (part as Record<string, unknown>)["type"] === "text") {
              const txt = (part as Record<string, unknown>)["text"];
              if (typeof txt === "string" && txt.trim()) return txt.trim().replace(/\s+/g, " ");
            }
          }
        }
      }
    } catch {
      /* transcript absent / unreadable */
    }
    return null;
  }

  private notify(
    surfaceId: string | null,
    workspaceId: string | null,
    title: string,
    body: string,
  ): void {
    this.notifications?.createAgentNotification({
      title,
      body,
      ...(workspaceId !== null ? { workspaceId } : {}),
      ...(surfaceId !== null ? { surfaceId } : {}),
    });
  }

  // ── effective-status merge + coalesced push ────────────────────────────────

  /** What the agent's own signals say (hooks, else title/footer/detector). */
  private baseStatus(rec: SurfaceRec): AgentStatus {
    if (rec.hookStatus !== null && nowMs() - rec.hookAt < HOOK_TTL_MS) return rec.hookStatus;
    return rec.runtimeStatus;
  }

  /** The base status, corrected by the transcript: open questions, running subagents. */
  private effectiveStatus(rec: SurfaceRec): AgentStatus {
    const base = this.baseStatus(rec);
    const work = rec.work;
    if (work === null || base === "awaiting-input") return base;
    // A tool call left open while the title is idle is a permission dialog.
    if (work.asking === "question" || (work.asking === "tool" && base === "idle")) return "awaiting-input";
    if (base === "idle" && work.agents > 0) return "running";
    return base;
  }

  private recompute(surfaceId: string): void {
    const rec = this.surfaces.get(surfaceId);
    if (!rec) return;
    const status = this.effectiveStatus(rec);
    // Transition into awaiting-input raises the "needs attention" ring/toast
    // regardless of whether a hook or the detector drove it (cmux behavior).
    if (status === "awaiting-input" && rec.publishedStatus !== "awaiting-input") {
      const name = rec.hookAgentName ?? rec.runtimeAgentName ?? "Agent";
      this.notify(surfaceId, rec.workspaceId, `${name} needs input`, "Waiting for your response");
    }
    if (status !== rec.publishedStatus) {
      this.events?.emit({
        name: "agent.status.changed",
        category: "agent",
        source: rec.hookAgentId ?? rec.runtimeAgentId ?? "agent",
        workspaceId: rec.workspaceId,
        surfaceId,
        payload: {
          status,
          previous_status: rec.publishedStatus,
          agent_id: rec.hookAgentId ?? rec.runtimeAgentId ?? null,
        },
      });
    }
    rec.publishedStatus = status;
    this.schedulePush();
  }

  private surfaceState(surfaceId: string, rec: SurfaceRec): AgentSurfaceState {
    const agentId = rec.hookAgentId ?? rec.runtimeAgentId;
    let resumeCommand: string | null = null;
    if (rec.sessionId && agentId) {
      const entry = agentById(agentId);
      if (entry) resumeCommand = entry.resumeCommand(rec.sessionId).join(" ");
    }
    const chat = this.chatOf?.(surfaceId) ?? null;
    return {
      surfaceId,
      agentId: agentId ?? (chat ? "claude" : null),
      agentName: rec.hookAgentName ?? rec.runtimeAgentName,
      status: this.effectiveStatus(rec),
      lastCritical: rec.lastCritical,
      sessionId: rec.sessionId ?? chat?.sessionId ?? null,
      resumeCommand,
      chat,
      codexChat: this.codexOf?.(surfaceId) ?? null,
      note: this.notes.get(surfaceId) ?? null,
      sleeping: this.sleeping.get(surfaceId) ?? null,
      waitingMessages: this.waiting.get(surfaceId) ?? 0,
      command: this.commandRunning(surfaceId, rec),
    };
  }

  /** Watch a pane's raw output until the returned stop() is called. */
  tap(surfaceId: string, fn: (chunk: string) => void): () => void {
    let set = this.taps.get(surfaceId);
    if (!set) this.taps.set(surfaceId, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.taps.delete(surfaceId);
    };
  }

  /** Is the pane's agent itself busy (null: not tracked)? Subagents left running do not count. */
  statusOf(surfaceId: string): AgentStatus | null {
    const rec = this.surfaces.get(surfaceId);
    return rec ? this.baseStatus(rec) : null;
  }

  /** The status the sidebar shows: open questions and running subagents count (null: not tracked). */
  shownStatusOf(surfaceId: string): AgentStatus | null {
    const rec = this.surfaces.get(surfaceId);
    return rec ? this.effectiveStatus(rec) : null;
  }

  /** Mark a pane asleep (pane-sleep.ts) or awake (null). */
  setSleeping(surfaceId: string, info: PaneSleepInfo | null): void {
    if (info === null) this.sleeping.delete(surfaceId); else this.sleeping.set(surfaceId, info);
    this.schedulePush();
  }

  /** A short line for the pane header (limit-failover moves and waits); null clears it. */
  setNote(surfaceId: string, note: string | null): void {
    if (note === null) this.notes.delete(surfaceId); else this.notes.set(surfaceId, note);
    this.schedulePush();
  }

  /** How many AI messages wait for this pane (pane header badge); 0 clears it. */
  setWaiting(surfaceId: string, count: number): void {
    if ((this.waiting.get(surfaceId) ?? 0) === count) return;
    if (count <= 0) this.waiting.delete(surfaceId); else this.waiting.set(surfaceId, count);
    this.schedulePush();
  }

  /** Source of the Claude (and Codex) chat open in each pane (see chat-binding.ts). */
  setChatSource(chatOf: (surfaceId: string) => ChatBinding | null, codexOf?: (surfaceId: string) => CodexChat | null): void {
    this.chatOf = chatOf;
    this.codexOf = codexOf ?? null;
  }

  /** The chat source changed: republish so the session snapshot picks it up. */
  chatsChanged(): void {
    this.schedulePush();
  }

  private view(): AgentStateView {
    const surfaces: Record<string, AgentSurfaceState> = {};
    const workspaces: Record<string, AgentWorkspaceState> = {};
    for (const [id, rec] of this.surfaces) {
      // A surface with no identified agent and idle status carries no UI signal.
      const state = this.surfaceState(id, rec);
      if (state.agentId === null && state.status === "idle" && state.agentName === null && !state.command) continue;
      surfaces[id] = state;
      const wsId = rec.workspaceId;
      if (wsId === null) continue;
      const cur = workspaces[wsId];
      if (cur === undefined || statusRank(state.status) > statusRank(cur.status)) {
        workspaces[wsId] = {
          agentId: state.agentId,
          agentName: state.agentName,
          status: state.status,
        };
      }
    }
    return { surfaces, workspaces };
  }

  private schedulePush(): void {
    if (this.pushTimer !== null) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      // M8 multi-window: broadcast; each renderer's agent store ignores surfaces
      // it does not own (surface ids are disjoint per window).
      this.broadcast(Channels.agentState, this.view());
    }, PUSH_COALESCE_MS);
  }

  // ── install context resolution (home injectable for tests) ─────────────────

  private resolvePlatform(raw: unknown): PlatformKind {
    if (raw === "win" || raw === "posix") return raw;
    return process.platform === "win32" ? "win" : "posix";
  }

  private resolveHome(raw: unknown, platform: PlatformKind): string {
    if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
    const override = process.env.CWINMUX_AGENT_HOME?.trim();
    if (override) return override;
    if (platform === "win") return process.env.USERPROFILE ?? homedir();
    return process.env.HOME ?? homedir();
  }

  /**
   * Installs the bridge `.mjs` + the platform shim(s) so a native-Windows hook
   * needs no system node (M8 bridge fix). The `.cmd`/`.sh` shims run the app's
   * BUNDLED Electron as node (`ELECTRON_RUN_AS_NODE=1`, same as cli-shims); the
   * hook command generated for a `win` world points at the `.cmd`.
   */
  private installBridgeFiles(ctx: InstallContext): void {
    const mjs = ctx.bridgePath;
    installBridge(mjs, generateBridgeScript());
    const electron = process.execPath;
    if (ctx.platform === "win") {
      installBridge(bridgeCmdPath(mjs), generateBridgeCmdShim(electron, mjs));
    } else {
      // A POSIX/WSL world usually has node, but ship the node-less fallback too
      // (a WSL distro without node can point CWINMUX hooks at this shim).
      installBridge(bridgeShPath(mjs), generateBridgeShShim(electron, mjs));
    }
  }

  private installCtx(params: JsonObject): InstallContext {
    const platform = this.resolvePlatform(params["platform"]);
    const home = this.resolveHome(params["home"], platform);
    return {
      platform,
      home,
      env: process.env,
      bridgePath: defaultBridgeInstallPath({ platform, home }, this.userDataDir),
      nodeCommand: "node",
    };
  }

  /**
   * Resolve which agents an install/status verb targets. `includeOffPath`
   * lists every hook-capable agent regardless of PATH — used for `--dry-run`,
   * which is a preview of what WOULD be installed (matching cmux's
   * install-time "skip if not on PATH" only for the real install path).
   */
  private targetAgents(params: JsonObject, includeOffPath = false): string[] {
    const raw = typeof params["agent"] === "string" ? params["agent"].trim().toLowerCase() : "all";
    if (raw && raw !== "all") {
      const entry = agentById(raw);
      return entry ? [entry.id] : [];
    }
    // "all": every hook-capable agent (dry-run) / those on PATH (real install).
    return hookCapableAgents()
      .filter((e) => includeOffPath || this.onPath(e))
      .map((e) => e.id);
  }

  private onPath(entry: ReturnType<typeof hookCapableAgents>[number]): boolean {
    const names = process.platform === "win32" ? entry.executables.win : entry.executables.posix;
    const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
    for (const dir of dirs) {
      for (const name of names) {
        try {
          if (existsSync(join(dir, name))) return true;
        } catch {
          /* ignore */
        }
      }
    }
    return false;
  }

  // ── hooks setup / uninstall / status control methods ───────────────────────

  private hooksSetup(params: JsonObject) {
    const ctx = this.installCtx(params);
    const dryRun = params["dry_run"] === true;
    const ids = this.targetAgents(params, dryRun);
    if (ids.length === 0) {
      return ok({ dry_run: dryRun, bridge_path: ctx.bridgePath, results: [] });
    }
    if (!dryRun) {
      try {
        this.installBridgeFiles(ctx);
      } catch (e) {
        return err("internal_error", `bridge install failed: ${(e as Error).message}`);
      }
    }
    const results = ids.map((id) => {
      const entry = agentById(id)!;
      const plan = planInstall(id, ctx);
      if (plan.edits.length === 0) {
        return {
          agent: id,
          display_name: entry.displayName,
          status: "detection-only",
          note: plan.note ?? null,
          files: [] as JsonObject[],
        };
      }
      if (dryRun) {
        return {
          agent: id,
          display_name: entry.displayName,
          status: "planned",
          note: plan.note ?? null,
          files: plan.edits.map((e) => ({ path: e.path, role: e.role, marker: e.marker })),
        };
      }
      const outcome = applyInstall(plan);
      return {
        agent: id,
        display_name: entry.displayName,
        status: outcome.ok ? "ok" : "error",
        note: plan.note ?? null,
        files: outcome.results.map((r) => ({
          path: r.path,
          role: r.role,
          status: r.status,
          ...(r.error !== undefined ? { error: r.error } : {}),
        })),
      };
    });
    return ok({ dry_run: dryRun, bridge_path: ctx.bridgePath, results });
  }

  private hooksUninstall(params: JsonObject) {
    const ctx = this.installCtx(params);
    const ids = this.targetAgents({ ...params, agent: params["agent"] ?? "all" });
    // For uninstall "all", target every hook-capable agent (not only on-PATH),
    // so a config left behind after the binary was removed is still cleaned.
    const targets =
      typeof params["agent"] === "string" && params["agent"] !== "all"
        ? ids
        : hookCapableAgents().map((e) => e.id);
    const results = targets.map((id) => {
      const entry = agentById(id)!;
      const plan = planInstall(id, ctx);
      const outcome = applyRemove(plan);
      return {
        agent: id,
        display_name: entry.displayName,
        status: outcome.ok ? "ok" : "error",
        files: outcome.results.map((r) => ({ path: r.path, role: r.role, status: r.status })),
      };
    });
    return ok({ bridge_path: ctx.bridgePath, results });
  }

  private hooksStatus(params: JsonObject) {
    const ctx = this.installCtx(params);
    const bridgeExists = existsSync(ctx.bridgePath);
    const results = hookCapableAgents().map((entry) => {
      const files = resolveHookFiles(entry, ctx).map((f) => {
        let present = false;
        let marked = false;
        try {
          present = existsSync(f.path);
          if (present) {
            const body = readFileSync(f.path, "utf8");
            marked = body.includes(BRIDGE_MARKER) || body.includes(GENERATED_FILE_MARKER);
          }
        } catch {
          /* unreadable */
        }
        return { path: f.path, role: f.role, present, marked };
      });
      const installed = files.length > 0 && files.every((f) => f.marked);
      return {
        agent: entry.id,
        display_name: entry.displayName,
        installed,
        on_path: this.onPath(entry),
        files,
      };
    });
    return ok({ bridge_path: ctx.bridgePath, bridge_exists: bridgeExists, results });
  }

  // ── resume-session index (renderer IPC) ────────────────────────────────────

  private agentSessionHome(): string {
    const platform: PlatformKind = process.platform === "win32" ? "win" : "posix";
    return this.resolveHome(undefined, platform);
  }

  private expandCwd(cwd: string | null): string | undefined {
    if (cwd === null) return undefined;
    const home = this.agentSessionHome();
    if (cwd === "~") return home;
    if (cwd.startsWith("~/") || cwd.startsWith("~\\")) return join(home, cwd.slice(2));
    if (!cwd.trim()) return undefined;
    return cwd;
  }

  listSessions(cwd: string | null): AgentSessionEntry[] {
    const filter = this.expandCwd(cwd);
    const key = filter ?? "*";
    const now = nowMs();
    if (this.sessionsCache && this.sessionsCache.key === key && now - this.sessionsCache.at < SESSIONS_TTL_MS) {
      return this.sessionsCache.entries;
    }
    const platform: PlatformKind = process.platform === "win32" ? "win" : "posix";
    const ctx = { platform, home: this.agentSessionHome(), env: process.env };
    const opts = filter !== undefined ? { cwdFilter: filter, limit: 40 } : { limit: 40 };
    const entries: AgentSessionEntry[] = [];
    for (const agentId of ["claude", "codex"]) {
      let list: ReturnType<typeof readAgentSessions>;
      try {
        list = readAgentSessions(agentId, ctx, opts);
      } catch {
        list = [];
      }
      for (const s of list) {
        entries.push({
          id: s.id,
          agent: s.agent,
          sessionId: s.sessionId,
          title: s.title,
          preview: s.preview ?? null,
          cwd: s.cwd ?? null,
          ageMs: Math.max(0, now - s.modifiedMs),
          resumeCommand: s.resumeCommand.join(" "),
        });
      }
    }
    entries.sort((a, b) => a.ageMs - b.ageMs);
    const capped = entries.slice(0, 40);
    this.sessionsCache = { key, at: now, entries: capped };
    return capped;
  }

  dispose(): void {
    if (this.workTimer) clearInterval(this.workTimer);
    this.workTimer = null;
    if (this.pushTimer !== null) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    for (const [id, rec] of this.surfaces) {
      for (const off of rec.offs) off();
      this.activity.stop(id);
    }
    this.surfaces.clear();
    ipcMain.removeHandler(Channels.agentGetState);
    ipcMain.removeHandler(Channels.agentSessions);
  }
}
