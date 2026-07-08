/**
 * Terminal agent status detection — monitors PTY output for known AI-agent
 * prompt patterns and status indicators. Status display only; no content is
 * captured, stored, or transmitted.
 *
 * Ported from wmux (https://github.com/openwong2kim/wmux), MIT, Copyright (c)
 * 2025 openwong2kim. See ATTRIBUTION.md. cmux-win adds Codex/Pi TUI patterns
 * and keeps the identical gate/dedup/ANSI-strip design.
 *
 * DESIGN: only patterns UNIQUE to each agent's output. Never generic strings
 * ("Done", "Failed", "?") that match normal shell output — false positives are
 * worse than missed detections.
 */

/** Status the detector emits. `idle` (absence of an agent) is never emitted. */
export type AgentEventStatus = "running" | "waiting" | "awaiting_input" | "complete";

export interface AgentEvent {
  readonly agent: string;
  readonly status: AgentEventStatus;
  readonly message: string;
}

export interface CriticalEvent {
  readonly action: string;
  readonly riskLevel: "review" | "critical";
}

type AgentEventCallback = (event: AgentEvent) => void;
type CriticalEventCallback = (event: CriticalEvent) => void;

/**
 * Canonical lowercase slug shared with catalog `detectPatternsKey` and hook
 * signals. Must stay in lock-step with the catalog so process/output/hook
 * detection agree on one identity.
 */
export type AgentSlug =
  | "claude"
  | "codex"
  | "pi"
  | "gemini"
  | "aider"
  | "opencode"
  | "copilot"
  | "cursor";

interface AgentPatternRule {
  readonly regex: RegExp;
  readonly status: AgentEventStatus;
  readonly message: string;
}

interface AgentPattern {
  /** Display name surfaced in UI. */
  readonly agent: string;
  /** Canonical slug (matches catalog + hook signals). */
  readonly slug: AgentSlug;
  /** Gate regex: patterns are only checked once the gate has matched. */
  readonly gate?: RegExp;
  readonly patterns: readonly AgentPatternRule[];
}

/** Maps display name → slug for consumers holding an `AgentEvent`. */
export function agentDisplayToSlug(display: string): AgentSlug | undefined {
  switch (display) {
    case "Claude Code":
      return "claude";
    case "Codex":
    case "Codex CLI":
      return "codex";
    case "Pi":
      return "pi";
    case "Gemini CLI":
      return "gemini";
    case "Aider":
      return "aider";
    case "OpenCode":
      return "opencode";
    case "GitHub Copilot CLI":
      return "copilot";
    case "Cursor":
      return "cursor";
    default:
      return undefined;
  }
}

/**
 * Maps an emitted status to the hook-signal kind the dedup ledger uses.
 * `waiting`/`complete` both collapse to `agent.stop` (same user-visible
 * "turn finished" event). Returns null when there is no hook analog.
 */
export function agentStatusToSignalKind(
  status: AgentEventStatus,
): "agent.stop" | "agent.activity" | "agent.awaiting_input" | null {
  switch (status) {
    case "waiting":
    case "complete":
      return "agent.stop";
    case "running":
      return "agent.activity";
    case "awaiting_input":
      return "agent.awaiting_input";
    default:
      return null;
  }
}

// Box-drawing + whitespace glyphs Claude/Codex TUIs frame prompt lines with.
const BOX = "\\s│║┃═━─┄┅┆┇┈┉╭╮╯╰╔╗╝╚┌┐┘└·";

const AGENT_PATTERNS: readonly AgentPattern[] = [
  // ── Claude Code ──────────────────────────────────────────────────────────
  {
    agent: "Claude Code",
    slug: "claude",
    // Startup banner. \s* tolerates the ANSI-stripped "ClaudeCode" collapse.
    gate: /Claude\s*Code|claude-code|╭.*Claude/,
    patterns: [
      { regex: /bypass permissions on/, status: "waiting", message: "Ready for input" },
      { regex: /shift\+tab to cycle/, status: "waiting", message: "Ready for input" },
      // Approval prompts — whole-line-anchored inside the box frame so
      // conversational mentions ("If it asks Do you want to proceed, say no")
      // do not false-positive.
      {
        regex: new RegExp(`^[${BOX}]*Do you want to proceed\\?[${BOX}]*$`),
        status: "awaiting_input",
        message: "Approval requested",
      },
      {
        regex: new RegExp(
          `^[${BOX}]*Allow tool use for (?:[A-Z][A-Za-z]+|mcp__[A-Za-z0-9-]+__[A-Za-z0-9_-]+)\\??[${BOX}]*$`,
        ),
        status: "awaiting_input",
        message: "Tool approval requested",
      },
    ],
  },

  // ── Codex ─────────────────────────────────────────────────────────────────
  // Codex's TUI shows an "OpenAI Codex" banner and a footer prompt. It uses a
  // boxed composer; the ready hint reads "send" / "Ctrl+J newline". Approval
  // prompts read "Allow command?" / "approve this command".
  {
    agent: "Codex",
    slug: "codex",
    gate: /OpenAI Codex|Codex CLI|\bcodex\b.*v\d|╭.*Codex/,
    patterns: [
      { regex: /^codex>\s*$/, status: "waiting", message: "Waiting for input" },
      { regex: /send\s+.*newline/i, status: "waiting", message: "Ready for input" },
      {
        regex: new RegExp(`^[${BOX}]*Allow command\\?[${BOX}]*$`),
        status: "awaiting_input",
        message: "Command approval requested",
      },
      {
        regex: new RegExp(`^[${BOX}]*(?:Approve|Run) this command\\??[${BOX}]*$`),
        status: "awaiting_input",
        message: "Command approval requested",
      },
    ],
  },

  // ── Pi ──────────────────────────────────────────────────────────────────
  // Pi's TUI banner reads "Pi" / "pi vX"; the composer footer shows a "pi>"
  // style prompt when idle, and permission prompts read "Approve?".
  {
    agent: "Pi",
    slug: "pi",
    gate: /\bPi\b\s*(?:coding|agent|v\d)|\bpi\b\s+v\d|╭.*\bPi\b/,
    patterns: [
      { regex: /^pi>\s*$/, status: "waiting", message: "Waiting for input" },
      {
        regex: new RegExp(`^[${BOX}]*Approve\\?[${BOX}]*$`),
        status: "awaiting_input",
        message: "Approval requested",
      },
    ],
  },

  // ── Aider ─────────────────────────────────────────────────────────────────
  {
    agent: "Aider",
    slug: "aider",
    gate: /aider v\d|aider --|Aider v\d/,
    patterns: [
      { regex: /^aider>\s*$/, status: "waiting", message: "Waiting for input" },
      { regex: /Applied edit to/, status: "complete", message: "Edit applied" },
      // Aider's file-add / command-run confirmations end the turn awaiting y/n.
      {
        regex: /(?:Add .+ to the chat\?|Run shell command\?|Allow .+\?)\s*\(Y\)es\/\(N\)o/i,
        status: "awaiting_input",
        message: "Confirmation requested",
      },
    ],
  },

  // ── Gemini CLI ──────────────────────────────────────────────────────────
  // gemini-cli draws a boxed composer; the banner reads "Gemini CLI". Approval
  // prompts read "Apply this change?" / "Allow execution of…".
  {
    agent: "Gemini CLI",
    slug: "gemini",
    gate: /Gemini CLI|gemini-cli|╭.*Gemini/,
    patterns: [
      { regex: /Type your message or @path\/to\/file/i, status: "waiting", message: "Ready for input" },
      { regex: /^gemini>\s*$/, status: "waiting", message: "Waiting for input" },
      {
        regex: new RegExp(`^[${BOX}]*(?:Apply this change|Allow execution of .+)\\?[${BOX}]*$`),
        status: "awaiting_input",
        message: "Approval requested",
      },
    ],
  },

  // ── OpenCode ────────────────────────────────────────────────────────────
  // OpenCode's TUI shows an "opencode" banner + a boxed prompt; permission
  // prompts read "Allow this tool to run?" inside the frame.
  {
    agent: "OpenCode",
    slug: "opencode",
    gate: /opencode\b.*v\d|OpenCode|╭.*opencode/,
    patterns: [
      { regex: /^opencode>\s*$/, status: "waiting", message: "Waiting for input" },
      { regex: /\/help for commands/i, status: "waiting", message: "Ready for input" },
      {
        regex: new RegExp(`^[${BOX}]*Allow this tool to run\\?[${BOX}]*$`),
        status: "awaiting_input",
        message: "Tool approval requested",
      },
    ],
  },

  // ── GitHub Copilot CLI ────────────────────────────────────────────────────
  {
    agent: "GitHub Copilot CLI",
    slug: "copilot",
    gate: /gh copilot|copilot-cli/,
    patterns: [{ regex: /^copilot>\s*$/, status: "waiting", message: "Waiting for input" }],
  },
];

interface CriticalPattern {
  readonly regex: RegExp;
  readonly riskLevel: "review" | "critical";
  readonly label: string;
}

const CRITICAL_PATTERNS: readonly CriticalPattern[] = [
  { regex: /git\s+push\s+(?:.*--force|-f)\b/i, riskLevel: "critical", label: "git push --force" },
  { regex: /git\s+reset\s+--hard\b/i, riskLevel: "critical", label: "git reset --hard" },
  { regex: /git\s+clean\s+.*-f\b/i, riskLevel: "critical", label: "git clean -f" },
  { regex: /\brm\s+(?:.*-r.*-f|-f.*-r|-rf|-fr)\s+/i, riskLevel: "critical", label: "rm -rf" },
  { regex: /\brmdir\s+\/[sS]\s+/, riskLevel: "critical", label: "rmdir /S" },
  { regex: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i, riskLevel: "critical", label: "DROP TABLE/DATABASE" },
  { regex: /\bDELETE\s+FROM\b/i, riskLevel: "review", label: "DELETE FROM" },
  { regex: /\bTRUNCATE\s+TABLE\b/i, riskLevel: "critical", label: "TRUNCATE TABLE" },
  { regex: /\bnpm\s+publish\b/i, riskLevel: "critical", label: "npm publish" },
  { regex: /\bterraform\s+destroy\b/i, riskLevel: "critical", label: "terraform destroy" },
  { regex: /\bkubectl\s+delete\b/i, riskLevel: "review", label: "kubectl delete" },
];

const MAX_BUFFER = 16 * 1024;

// ANSI strip: CSI (incl. private-mode ?/</=/>), OSC, and charset designation.
// eslint-disable-next-line no-control-regex
const ANSI_STRIP = /\x1b(?:\[[0-9;?<=>]*[a-zA-Z@]|\][^\x07]*\x07|\([A-Z])/g;

export class AgentDetector {
  private callbacks: AgentEventCallback[] = [];
  private criticalCallbacks: CriticalEventCallback[] = [];
  private lineBuffer = "";
  private lastEmittedFor = new Map<string, string>();
  private activeAgents = new Set<string>();
  private lastAgent: string | null = null;

  /** Register an agent-status callback. Returns an unsubscribe fn. */
  onEvent(callback: AgentEventCallback): () => void {
    this.callbacks.push(callback);
    return () => {
      const idx = this.callbacks.indexOf(callback);
      if (idx >= 0) this.callbacks.splice(idx, 1);
    };
  }

  /** Register a critical-action callback. Returns an unsubscribe fn. */
  onCritical(callback: CriticalEventCallback): () => void {
    this.criticalCallbacks.push(callback);
    return () => {
      const idx = this.criticalCallbacks.indexOf(callback);
      if (idx >= 0) this.criticalCallbacks.splice(idx, 1);
    };
  }

  /** Agents whose gate has matched this session. */
  getActiveAgents(): string[] {
    return Array.from(this.activeAgents);
  }

  /** Most recently emitted agent name, or null. */
  getLastAgent(): string | null {
    return this.lastAgent;
  }

  /**
   * Clear emission dedup so turn N+1 can re-emit an identical prompt. The app
   * calls this on each ActivityMonitor `onActive` (new burst = new turn).
   */
  resetEmissionState(): void {
    this.lastEmittedFor.clear();
  }

  feed(data: string): void {
    this.lineBuffer += data;
    if (this.lineBuffer.length > MAX_BUFFER) {
      this.lineBuffer = this.lineBuffer.slice(-MAX_BUFFER);
    }
    // Split on LF and lone CR (TUI footers redraw with bare CR).
    const lines = this.lineBuffer.split(/\r?\n|\r(?!\n)/);
    this.lineBuffer = lines.pop() || "";

    for (const line of lines) {
      this.processLine(line);
    }

    // Also gate-check the unterminated tail: banners drawn with cursor moves
    // never complete a line, so their gate would otherwise match only by luck.
    const tail = this.lineBuffer.replace(ANSI_STRIP, "").trim();
    if (tail) this.checkGates(tail);
  }

  private checkGates(clean: string): void {
    for (const ap of AGENT_PATTERNS) {
      if (ap.gate && !this.activeAgents.has(ap.agent) && ap.gate.test(clean)) {
        this.activeAgents.add(ap.agent);
        this.lastAgent = ap.agent;
        for (const cb of this.callbacks) {
          cb({ agent: ap.agent, status: "running", message: "Agent started" });
        }
      }
    }
  }

  private processLine(line: string): void {
    const clean = line.replace(ANSI_STRIP, "").trim();
    if (!clean) return;

    for (const cp of CRITICAL_PATTERNS) {
      if (cp.regex.test(clean)) {
        const key = `critical:${cp.label}`;
        const value = clean.slice(0, 80);
        if (this.lastEmittedFor.get(key) === value) return;
        this.lastEmittedFor.set(key, value);
        for (const cb of this.criticalCallbacks) {
          cb({ action: cp.label, riskLevel: cp.riskLevel });
        }
        return;
      }
    }

    this.checkGates(clean);

    for (const ap of AGENT_PATTERNS) {
      if (ap.gate && !this.activeAgents.has(ap.agent)) continue;
      for (const p of ap.patterns) {
        const match = clean.match(p.regex);
        if (match) {
          const key = `${ap.agent}:${p.status}`;
          const value = match[0];
          if (this.lastEmittedFor.get(key) === value) return;
          this.lastEmittedFor.set(key, value);
          this.lastAgent = ap.agent;
          for (const cb of this.callbacks) {
            cb({ agent: ap.agent, status: p.status, message: match[1] || p.message });
          }
          return;
        }
      }
    }
  }
}
