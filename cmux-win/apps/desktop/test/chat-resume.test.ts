import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const primed = vi.hoisted(() => ({ map: null as Record<string, { resumeCommand: string | null; cwd: string }> | null }));
vi.mock("../src/renderer/terminal-instance", () => ({
  primeRestore: (map: Record<string, { resumeCommand: string | null; cwd: string }>) => { primed.map = map; },
  getInstance: () => undefined,
}));
vi.mock("../src/renderer/store/workspaceStore", () => ({ useWorkspaceStore: { getState: () => ({ hydrate: () => {} }) } }));
vi.mock("../src/renderer/store/agentStore", () => ({ useAgentStore: { getState: () => ({ view: { surfaces: {} } }) } }));
vi.mock("../src/renderer/pane-registry", () => ({ getPane: () => undefined }));
vi.mock("../src/renderer/diana-state", () => ({ useDianaStore: { getState: () => ({}) } }));

const { bindChats, claudeConfigDirs, readSessionFiles, surfaceForPid } = await import("../src/main/agents/chat-binding");
const { chatResumeCommand, restoreSessionBeforeRender } = await import("../src/renderer/session-restore");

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
