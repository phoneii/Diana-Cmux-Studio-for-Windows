/**
 * What a Claude pane is doing that its title does not say, read from the
 * chat's own transcript (owner 2026-12-07: no blue for a pane waiting on an
 * answer; a pane whose subagents still ran showed "done").
 *
 *   asking  — a tool call waits on the owner: AskUserQuestion / plan approval
 *             ("question"), or any other call still open, which while the
 *             title is idle is a permission dialog ("tool").
 *   agents  — subagents still running: an Agent call not yet answered, or a
 *             background one (`toolUseResult.status: "async_launched"`) whose
 *             `<task-notification>` (with its `<tool-use-id>`) has not arrived.
 *
 * Verified on real transcripts 2026-12-07 (Claude Code 2.1.334-2.1.337): the
 * AskUserQuestion tool_use is written when asked (01:55) and its tool_result
 * when answered (02:14); a finished background agent writes a
 * `queue-operation` enqueue holding the notification right away, even while
 * the main turn is busy.
 *
 * Reads only the bytes Claude appended since the last read (chats reach 100 MB).
 * Entries older than `since` (the claude process start) never count as open:
 * a resumed chat's calls died with the old process.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export interface PaneWork {
  asking: "question" | "tool" | null;
  agents: number;
}

const ASK_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);
const AGENT_TOOLS = new Set(["Agent", "Task"]);
/** First read of a chat: only its tail (anything older predates the process anyway). */
const FIRST_READ_BYTES = 2 * 1024 * 1024;
// shortcut: a background agent whose notification never shows up stops counting after 6 h; read Claude's task list if that ever bites.
const MAX_AGENT_MS = 6 * 3_600_000;
const TOOL_USE_ID = /<tool-use-id>([^<]+)<\/tool-use-id>/g;

export class TranscriptWork {
  private offset: number | null = null;
  private rest: Buffer = Buffer.alloc(0);
  /** Open tool calls: id → tool name. */
  private readonly open = new Map<string, string>();
  /** Background agents not reported back: tool_use id → launch ms. */
  private readonly background = new Map<string, number>();

  constructor(readonly file: string, private readonly since: number) {}

  /** Read what Claude appended since last time. */
  read(): void {
    let fd: number;
    try { fd = openSync(this.file, "r"); } catch { return; }
    try {
      const size = fstatSync(fd).size;
      if (this.offset === null || size < this.offset) {
        this.open.clear();
        this.background.clear();
        this.rest = Buffer.alloc(0);
        this.offset = Math.max(0, size - FIRST_READ_BYTES); // a cut first line fails to parse and is skipped
      }
      if (size <= this.offset) return;
      const buf = Buffer.alloc(size - this.offset);
      const got = readSync(fd, buf, 0, buf.length, this.offset);
      this.offset += got;
      const data = Buffer.concat([this.rest, buf.subarray(0, got)]);
      const end = data.lastIndexOf(0x0a);
      this.rest = end < 0 ? data : data.subarray(end + 1);
      if (end >= 0) for (const line of data.toString("utf8", 0, end).split("\n")) this.line(line);
    } finally {
      closeSync(fd);
    }
  }

  /** Feed one transcript line (exposed for tests). */
  line(raw: string): void {
    if (raw.includes("<task-notification>")) for (const m of raw.matchAll(TOOL_USE_ID)) this.background.delete(m[1]!);
    if (!raw.includes('"tool_use') && !raw.includes('"type":"user"')) return; // cheap skip: big request shapes, text
    let entry: Record<string, unknown>;
    try { entry = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
    if (entry.isSidechain === true) return;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    // A new message (not a tool result) means no dialog is open any more. Seen 2026-12-07: 3 of
    // 80 chats left a call without a result (Esc, a message sent mid-tool); it would stay blue.
    if (entry.type === "user" && entry.isMeta !== true && (typeof content === "string" || (Array.isArray(content) && !content.some((b: { type?: unknown }) => b?.type === "tool_result")))) {
      for (const [id, name] of this.open) if (!AGENT_TOOLS.has(name)) this.open.delete(id);
      return;
    }
    if (!Array.isArray(content)) return;
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    const fresh = at >= this.since;
    for (const block of content as Array<Record<string, unknown>>) {
      if (entry.type === "assistant" && block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        if (fresh) this.open.set(block.id, block.name);
      } else if (entry.type === "user" && block.type === "tool_result" && typeof block.tool_use_id === "string") {
        this.open.delete(block.tool_use_id);
        const result = entry.toolUseResult as { status?: unknown } | undefined;
        if (fresh && result?.status === "async_launched") this.background.set(block.tool_use_id, at);
      }
    }
  }

  state(now = Date.now()): PaneWork {
    let asking: PaneWork["asking"] = null;
    let agents = 0;
    for (const name of this.open.values()) {
      if (ASK_TOOLS.has(name)) asking = "question";
      else if (AGENT_TOOLS.has(name)) agents++;
      else asking ??= "tool";
    }
    for (const [id, at] of this.background) {
      if (now - at > MAX_AGENT_MS) this.background.delete(id);
      else agents++;
    }
    return { asking, agents };
  }
}
