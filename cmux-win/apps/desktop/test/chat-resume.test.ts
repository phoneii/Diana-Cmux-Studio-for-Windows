import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const primed = vi.hoisted(() => ({ map: null as Record<string, { resumeCommand: string | null; cwd: string }> | null }));
vi.mock("../src/renderer/terminal-instance", () => ({
  primeRestore: (map: Record<string, { resumeCommand: string | null; cwd: string }>) => { primed.map = map; },
  getInstance: () => undefined,
}));
const stores = vi.hoisted(() => ({ surfaces: {} as Record<string, unknown>, agents: {} as Record<string, unknown> }));
vi.mock("../src/renderer/store/workspaceStore", () => ({ useWorkspaceStore: { getState: () => ({ hydrate: () => {}, surfaces: stores.surfaces, workspaces: [] }) } }));
vi.mock("../src/renderer/store/agentStore", () => ({ useAgentStore: { getState: () => ({ view: { surfaces: stores.agents } }) } }));
vi.mock("../src/renderer/pane-registry", () => ({ getPane: () => undefined }));
vi.mock("../src/renderer/diana-state", () => ({ useDianaStore: { getState: () => ({}) } }));

const { bindChats, bindCodexChats, claudeConfigDirs, codexHomes, parseProcesses, readSessionFiles, surfaceForPid } = await import("../src/main/agents/chat-binding");
const { buildSnapshot, chatResumeCommand, restoreSessionBeforeRender } = await import("../src/renderer/session-restore");

const SID = "fa4b695b-8917-40cc-a394-d6972be5bdd2";
let home: string | null = null;
afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }); home = null; });

describe("which chat is open in each pane", () => {
  it("reads every account's live session files", () => {
    home = mkdtempSync(join(tmpdir(), "chat-bind-"));
    mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
    mkdirSync(join(home, ".claude-accounts", "claude-b", "sessions"), { recursive: true });
    writeFileSync(join(home, ".claude", "sessions", "100.json"), JSON.stringify({ pid: 100, sessionId: SID, cwd: "D:\\work", kind: "interactive" }));
    writeFileSync(join(home, ".claude-accounts", "claude-b", "sessions", "200.json"), JSON.stringify({ pid: 200, sessionId: SID.replace("fa", "fb"), cwd: "C:\\Users\\me" }));
    writeFileSync(join(home, ".claude", "sessions", "300.json"), "{half-written");
    writeFileSync(join(home, ".claude", "sessions", "400.json"), JSON.stringify({ pid: 400, sessionId: "../../etc", cwd: "x" }));
    const found = readSessionFiles(claudeConfigDirs(home));
    expect([...found.keys()].sort()).toEqual([100, 200]);
    expect(found.get(100)).toEqual({ sessionId: SID, cwd: "D:\\work", configDir: null, pid: 100 });
    expect(found.get(200)?.configDir).toBe(join(home, ".claude-accounts", "claude-b"));
  });

  it("also reads accounts.json profiles kept outside ~/.claude-accounts, once per folder (2026-12-06)", () => {
    // A profile whose config folder is the home folder itself.
    home = mkdtempSync(join(tmpdir(), "chat-bind-"));
    mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
    mkdirSync(join(home, ".claude-accounts", "claude-b", "sessions"), { recursive: true });
    mkdirSync(join(home, "sessions"), { recursive: true });
    writeFileSync(join(home, "sessions", "500.json"), JSON.stringify({ pid: 500, sessionId: SID, cwd: "D:\\work", kind: "interactive" }));
    const dirs = claudeConfigDirs(home, [home, `${home}/`, join(home, ".claude-accounts", "claude-b"), join(home, ".claude"), ""]);
    expect(dirs.map((d) => d.dir)).toEqual([join(home, ".claude"), join(home, ".claude-accounts", "claude-b"), home]);
    const found = readSessionFiles(dirs);
    expect(found.get(500)).toEqual({ sessionId: SID, cwd: "D:\\work", configDir: home, pid: 500 });
  });

  it("resumes in the folder that holds the chat, not where Claude was started (2026-11-30)", () => {
    // Pane started in the home folder, then a workspace chat was resumed there:
    // the session file says home, but the chat is saved under the workspace project.
    home = mkdtempSync(join(tmpdir(), "chat-bind-"));
    const dir = join(home, ".claude");
    mkdirSync(join(dir, "sessions"), { recursive: true });
    mkdirSync(join(dir, "projects", "d---work--my-app"), { recursive: true });
    mkdirSync(join(dir, "projects", "C--Users-me"), { recursive: true });
    writeFileSync(join(dir, "sessions", "100.json"), JSON.stringify({ pid: 100, sessionId: SID, cwd: String.raw`C:\Users\me`, kind: "interactive" }));
    writeFileSync(join(dir, "projects", "d---work--my-app", `${SID}.jsonl`), [
      JSON.stringify({ type: "user", cwd: String.raw`D:\.work\.my_app` }),
      JSON.stringify({ type: "user", cwd: String.raw`C:\Users\me` }),
    ].join("\n"));
    const other = SID.replace("fa", "fc");
    writeFileSync(join(dir, "sessions", "200.json"), JSON.stringify({ pid: 200, sessionId: other, cwd: String.raw`C:\Users\me` }));
    writeFileSync(join(dir, "projects", "C--Users-me", `${other}.jsonl`), JSON.stringify({ cwd: String.raw`C:\Users\me` }));
    const found = readSessionFiles(claudeConfigDirs(home));
    expect(found.get(100)?.cwd).toBe(String.raw`D:\.work\.my_app`);
    expect(found.get(200)?.cwd).toBe(String.raw`C:\Users\me`); // started where its chat lives: unchanged
  });

  it("matches a chat to the pane whose shell started it, and drops dead processes", () => {
    const sessions = new Map([
      [10, { sessionId: SID, cwd: "D:\\a", configDir: null }],
      [11, { sessionId: SID, cwd: "D:\\b", configDir: null }], // launched via cmd inside the shell
      [12, { sessionId: SID, cwd: "D:\\c", configDir: null }], // process already exited
    ]);
    const parents = new Map([[10, 1], [11, 7], [7, 2], [1, 0], [2, 0]]);
    const roots = new Map([["surface:1", 1], ["surface:2", 2]]);
    const bound = bindChats(sessions, parents, roots);
    expect(bound.get("surface:1")?.cwd).toBe("D:\\a");
    expect(bound.get("surface:2")?.cwd).toBe("D:\\b");
    expect(bound.size).toBe(2);
    expect(surfaceForPid(99, parents, new Map([[1, "surface:1"]]))).toBeNull();
  });
});

describe("restart brings every chat back", () => {
  it("builds the resume line with the chat's own folder and the pane's account", () => {
    // The folder rides in the line: main re-stamps the snapshot cwd with the shell's
    // cwd (home), and resuming there made Claude ask to trust the home folder and exit.
    const cwd = "D:\\work\\.my-project";
    expect(chatResumeCommand({ sessionId: SID, cwd, configDir: "C:\\Users\\me\\.claude-accounts\\claude-b" }, "powershell"))
      .toBe(`Set-Location -LiteralPath '${cwd}'; $env:CLAUDE_CONFIG_DIR = 'C:\\Users\\me\\.claude-accounts\\claude-b'; claude --resume ${SID}`);
    expect(chatResumeCommand({ sessionId: SID, cwd: "D:\\it's", configDir: null }, "powershell"))
      .toBe(`Set-Location -LiteralPath 'D:\\it''s'; Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; claude --resume ${SID}`);
    expect(chatResumeCommand({ sessionId: SID, cwd, configDir: null }, "auto")).toBeNull();
    expect(chatResumeCommand({ sessionId: SID, cwd: "D:\\x\r\nevil", configDir: null }, "powershell")).toBeNull();
  });

  it("types the saved resume command on restore instead of waiting for a click", async () => {
    const resume = `Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; claude --resume ${SID}`;
    vi.stubGlobal("window", { cwinmux: { getRestore: async () => ({ snapshot: {
      workspaces: [{ id: "workspace:1" }],
      surfaces: {
        "surface:1": { id: "surface:1", shell: "powershell", cwd: "D:\\work", title: "", agentResumeCommand: resume },
        "surface:2": { id: "surface:2", shell: "powershell", cwd: "D:\\other", title: "" },
      },
    } }) } });
    await restoreSessionBeforeRender();
    expect(primed.map?.["surface:1"]?.resumeCommand).toBe(resume + "\r");
    expect(primed.map?.["surface:2"]?.resumeCommand).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("Codex panes come back after a restart too (owner 2026-12-24)", () => {
  // Codex ids are UUIDv7: the first 48 bits are the creation time in ms.
  const at = (ms: number): string => { const h = ms.toString(16).padStart(12, "0"); return `${h.slice(0, 8)}-${h.slice(8)}-7000-8000-000000000000`; };
  const T = Date.UTC(2026, 11, 24, 7, 39, 56); // 14:39:56 in Bangkok
  const dayOf = (dir: string, ms: number): string => {
    const d = new Date(ms);
    return join(dir, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  };
  const rollout = (dir: string, id: string, ms: number, source: string, cwd: string, originator = "codex-tui"): void => {
    mkdirSync(dayOf(dir, ms), { recursive: true });
    const meta = { timestamp: new Date(ms).toISOString(), type: "session_meta", payload: { session_id: id, id, timestamp: new Date(ms).toISOString(), cwd, originator, source: JSON.parse(source), base_instructions: { text: "x".repeat(40_000) } } };
    writeFileSync(join(dayOf(dir, ms), `rollout-x-${id}.jsonl`), JSON.stringify(meta) + "\n" + JSON.stringify({ type: "event" }) + "\n");
  };
  const EXE = String.raw`"C:\npm\codex-win32-x64\vendor\bin\codex.exe"`;

  it("finds each pane's Codex chat: a fresh codex by start time, a resumed one by its id", () => {
    home = mkdtempSync(join(tmpdir(), "codex-bind-"));
    const codexB = join(home, "codex-b");
    const fresh = at(T + 2_000), guardian = at(T + 3_000), exec = at(T + 2_500), ide = at(T + 2_200), old = at(T - 3 * 86_400_000);
    // Real pane chats say source "vscode" (the TUI talks to the shared app-server) and originator codex-tui.
    rollout(join(home, ".codex"), fresh, T + 2_000, '"vscode"', String.raw`\\?\D:\work\scan`);
    rollout(join(home, ".codex"), guardian, T + 3_000, '{"subagent":{"other":"guardian"}}', String.raw`D:\work\scan`);
    rollout(join(home, ".codex"), exec, T + 2_500, '"exec"', String.raw`E:\next`, "codex_exec");
    rollout(join(home, ".codex"), ide, T + 2_200, '"vscode"', String.raw`D:\ide`, "codex_vscode");
    rollout(codexB, old, T - 3 * 86_400_000, '"cli"', String.raw`D:\old chat`);
    const procs = [
      { pid: 30, startedAt: T, args: `${EXE} "You were started by cmux-win delegate. Do not resume ${old}."` },
      { pid: 31, startedAt: T + 1_000, args: `${EXE} resume ${old}` },
      { pid: 32, startedAt: T + 5_000, args: `${EXE} app-server --listen` },
      { pid: 34, startedAt: T + 1_500, args: `${EXE} resume --last` },
    ];
    const parents = new Map([[30, 20], [20, 1], [31, 2], [32, 30], [34, 4], [1, 0], [2, 0], [4, 0]]);
    const roots = new Map([["surface:377", 1], ["surface:378", 2], ["surface:8", 4]]);
    const bound = bindCodexChats(procs, parents, roots, codexHomes(home, [codexB]));
    expect(bound.get("surface:377")).toEqual({ sessionId: fresh, cwd: String.raw`D:\work\scan`, configDir: null });
    expect(bound.get("surface:378")).toEqual({ sessionId: old, cwd: String.raw`D:\old chat`, configDir: codexB });
    expect(bound.has("surface:8")).toBe(false); // resume --last names no chat: no guess
    expect(bound.size).toBe(2);
  });

  it("an idle codex does not take the chat of a pane started after it (review 2026-12-24)", () => {
    home = mkdtempSync(join(tmpdir(), "codex-bind-"));
    const later = at(T + 12_000);
    rollout(join(home, ".codex"), later, T + 12_000, '"cli"', String.raw`D:\b`);
    const procs = [{ pid: 40, startedAt: T, args: EXE }, { pid: 41, startedAt: T + 10_000, args: EXE }];
    const bound = bindCodexChats(procs, new Map([[40, 1], [41, 2], [1, 0], [2, 0]]), new Map([["surface:A", 1], ["surface:B", 2]]), codexHomes(home));
    expect(bound.get("surface:B")?.sessionId).toBe(later);
    expect(bound.has("surface:A")).toBe(false);
  });

  it("reads codex.exe start times and command lines from the process table", () => {
    const p = parseProcesses("10,1\r\n30,20,1798097995000,codex.exe resume a,b\r\n\r\n4,0\r\nbad,line\r\n");
    expect([...p.parents]).toEqual([[10, 1], [30, 20], [4, 0]]);
    expect(p.codex).toEqual([{ pid: 30, startedAt: 1798097995000, args: "codex.exe resume a,b" }]);
  });

  it("saves `codex resume <id>` in the chat's folder and account for a Codex pane", () => {
    const id = at(T);
    stores.surfaces = { "surface:377": { shell: "powershell", cwd: "C:/Users/me", title: "codex", kind: "terminal" } };
    stores.agents = { "surface:377": { codexChat: { sessionId: id, cwd: String.raw`D:\work\scan`, configDir: null } } };
    const snap = buildSnapshot(false).surfaces["surface:377"]!;
    expect(snap.agentId).toBe("codex");
    expect(snap.agentResumeCommand).toBe(String.raw`Set-Location -LiteralPath 'D:\work\scan'; Remove-Item Env:CODEX_HOME -ErrorAction SilentlyContinue; codex resume ` + id);
    stores.agents = { "surface:377": { codexChat: { sessionId: id, cwd: "D:\\w", configDir: "C:\\codex-b" } } };
    expect(buildSnapshot(false).surfaces["surface:377"]!.agentResumeCommand).toBe(`Set-Location -LiteralPath 'D:\\w'; $env:CODEX_HOME = 'C:\\codex-b'; codex resume ${id}`);
    stores.surfaces = {};
    stores.agents = {};
  });
});
