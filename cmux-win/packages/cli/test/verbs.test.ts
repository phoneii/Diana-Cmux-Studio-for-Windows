/**
 * Verb tests: each M2 verb runs against the control-protocol InMemoryFacade
 * over a REAL unix socket, through the real ControlClient — the same wire
 * path as production.
 */
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  attachFacade,
  ControlClient,
  ControlServer,
  InMemoryFacade,
  ok,
  type JsonObject,
} from "@cmux-win/control-protocol";
import { runCli } from "../src/cli.js";
import type { ClientFactory, CliIO } from "../src/io.js";

interface Captured {
  io: CliIO;
  out: string[];
  errs: string[];
}

function makeIO(env: Record<string, string | undefined> = {}): Captured {
  const out: string[] = [];
  const errs: string[] = [];
  return {
    out,
    errs,
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => errs.push(line),
      env,
      platform: "linux",
    },
  };
}

const clientFactory: ClientFactory = (ref, options) => ControlClient.connect(ref, options);

let server: ControlServer;
let facade: InMemoryFacade;
let socketRef: string;

beforeEach(async () => {
  server = new ControlServer();
  facade = new InMemoryFacade({
    eventBus: server.events,
    workspaces: [
      { title: "main", surfaceTitles: ["zsh", "npm run dev"] },
      { title: "docs", surfaceTitles: ["vim"] },
    ],
  });
  attachFacade(server, facade);
  const name = `cwinmux-cli-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  socketRef = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  await server.listen(socketRef);
});

afterEach(async () => {
  await server.close();
});

function run(argv: string[], env: Record<string, string | undefined> = {}) {
  const captured = makeIO(env);
  return runCli(["--socket", socketRef, ...argv], captured.io, clientFactory).then((code) => ({
    code,
    ...captured,
  }));
}

describe("ping", () => {
  it("prints PONG with exit 0", async () => {
    const { code, out } = await run(["ping"]);
    expect(code).toBe(0);
    expect(out).toEqual(["PONG"]);
  });
});

describe("identify", () => {
  it("prints the identify payload as JSON", async () => {
    const { code, out } = await run(["identify"]);
    expect(code).toBe(0);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect(payload["app"]).toBe("cmux-win");
    expect(payload["workspace_count"]).toBe(2);
  });

  it("passes caller context from the cmux terminal env", async () => {
    const workspaceId = facade.workspaces[0]!.id;
    const surfaceId = facade.workspaces[0]!.surfaces[0]!.id;
    const { code, out } = await run(["identify"], {
      CMUX_WORKSPACE_ID: workspaceId,
      CMUX_SURFACE_ID: surfaceId,
    });
    expect(code).toBe(0);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect(payload["caller"]).toEqual({ workspace_id: workspaceId, surface_id: surfaceId });
  });
});

describe("capabilities", () => {
  it("prints the advertised methods including events.stream", async () => {
    const { code, out } = await run(["capabilities"]);
    expect(code).toBe(0);
    const payload = JSON.parse(out[0]!) as JsonObject;
    const methods = payload["methods"] as string[];
    expect(methods).toContain("system.ping");
    expect(methods).toContain("workspace.list");
    expect(methods).toContain("surface.send_text");
    expect(methods).toContain("events.stream");
  });
});

describe("list-workspaces", () => {
  it("prints the upstream text rows", async () => {
    const { code, out } = await run(["list-workspaces"]);
    expect(code).toBe(0);
    expect(out).toEqual(["* workspace:1  main  [selected]", "  workspace:2  docs"]);
  });

  it("prints the wire JSON with --json", async () => {
    const { code, out } = await run(["list-workspaces", "--json", "--id-format", "both"]);
    expect(code).toBe(0);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect(payload["window_ref"]).toBe("window:1");
    const rows = payload["workspaces"] as JsonObject[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      ref: "workspace:1",
      title: "main",
      selected: true,
      pinned: false,
    });
    // Full upstream field set present.
    for (const key of [
      "id",
      "index",
      "custom_title",
      "has_custom_title",
      "description",
      "listening_ports",
      "remote",
      "current_directory",
      "custom_color",
      "latest_conversation_message",
      "latest_submitted_message",
      "latest_submitted_at",
    ]) {
      expect(Object.keys(rows[0]!)).toContain(key);
    }
  });

  it("--id-format refs strips UUID fields from JSON", async () => {
    const { out } = await run(["list-workspaces", "--json", "--id-format", "refs"]);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect(payload["window_id"]).toBeUndefined();
    expect(payload["window_ref"]).toBe("window:1");
    expect((payload["workspaces"] as JsonObject[])[0]!["id"]).toBeUndefined();
  });
});

describe("new-workspace / select-workspace / close-workspace", () => {
  it("creates a workspace and prints its handle", async () => {
    await run(["list-workspaces"]); // mint refs in list order
    const { code, out } = await run(["new-workspace", "--title", "build", "--cwd", "/repo"]);
    expect(code).toBe(0);
    expect(out).toEqual(["workspace:3"]);
    expect(facade.workspaces).toHaveLength(3);
    expect(facade.workspaces[2]!.customTitle).toBe("build");
    expect(facade.workspaces[2]!.currentDirectory).toBe("/repo");
  });

  it("selects a workspace by ref, index, and UUID", async () => {
    await run(["list-workspaces"]);
    const byRef = await run(["select-workspace", "--workspace", "workspace:2"]);
    expect(byRef.code).toBe(0);
    expect(byRef.out).toEqual(["OK"]);
    expect(facade.selectedIndex).toBe(1);

    const byIndex = await run(["select-workspace", "--workspace", "0"]);
    expect(byIndex.code).toBe(0);
    expect(facade.selectedIndex).toBe(0);

    const byUuid = await run(["select-workspace", "--workspace", facade.workspaces[1]!.id]);
    expect(byUuid.code).toBe(0);
    expect(facade.selectedIndex).toBe(1);
  });

  it("prints the mutation payload with --json", async () => {
    await run(["list-workspaces"]);
    const { out } = await run([
      "select-workspace",
      "--workspace",
      "workspace:2",
      "--json",
      "--id-format",
      "both",
    ]);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect(payload["workspace_ref"]).toBe("workspace:2");
    expect(payload["window_ref"]).toBe("window:1");
  });

  it("closes a workspace", async () => {
    await run(["list-workspaces"]);
    const { code, out } = await run(["close-workspace", "--workspace", "workspace:2"]);
    expect(code).toBe(0);
    expect(out).toEqual(["OK"]);
    expect(facade.workspaces).toHaveLength(1);
  });

  it("exits 1 with the server error for an unknown workspace", async () => {
    const { code, errs } = await run(["select-workspace", "--workspace", "workspace:99"]);
    expect(code).toBe(1);
    expect(errs[0]).toContain("Workspace not found");
  });

  it("requires --workspace", async () => {
    const { code, errs } = await run(["select-workspace"]);
    expect(code).toBe(1);
    expect(errs[0]).toContain("requires --workspace");
  });
});

describe("list-surfaces", () => {
  it("prints surface rows for the selected workspace", async () => {
    const { code, out } = await run(["list-surfaces"]);
    expect(code).toBe(0);
    expect(out).toEqual([
      "* surface:1  terminal  zsh  [focused]",
      "  surface:2  terminal  npm run dev",
    ]);
  });

  it("targets a workspace by ref and honors --json", async () => {
    await run(["list-workspaces"]);
    const { code, out } = await run([
      "list-surfaces",
      "--workspace",
      "workspace:2",
      "--json",
      "--id-format",
      "both",
    ]);
    expect(code).toBe(0);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect(payload["workspace_ref"]).toBe("workspace:2");
    const rows = payload["surfaces"] as JsonObject[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "terminal", title: "vim", focused: true });
  });
});

describe("send", () => {
  it("sends text to a surface by ref with escapes unescaped", async () => {
    await run(["list-surfaces"]); // mint surface refs
    const { code, out } = await run(["send", "--surface", "surface:2", "echo hi\\n"]);
    expect(code).toBe(0);
    expect(out).toEqual(["OK"]);
    expect(facade.sends).toEqual([
      { surfaceId: facade.workspaces[0]!.surfaces[1]!.id, text: "echo hi\n", raw: false },
    ]);
  });

  it("defaults the target from CMUX_SURFACE_ID / CMUX_WORKSPACE_ID", async () => {
    const workspaceId = facade.workspaces[0]!.id;
    const surfaceId = facade.workspaces[0]!.surfaces[1]!.id;
    const { code } = await run(["send", "hello"], {
      CMUX_WORKSPACE_ID: workspaceId,
      CMUX_SURFACE_ID: surfaceId,
    });
    expect(code).toBe(0);
    expect(facade.sends).toEqual([{ surfaceId, text: "hello", raw: false }]);
  });

  it("treats everything after -- as payload", async () => {
    const { code } = await run(["send", "--", "--json", "text"]);
    expect(code).toBe(0);
    expect(facade.sends[0]!.text).toBe("--json text");
  });

  it("--submit asks the app to deliver one submitted AI message", async () => {
    await run(["list-surfaces"]);
    const { code, out } = await run(["send", "--surface", "surface:2", "--submit", "--", "review", "please"]);
    expect(code).toBe(0);
    expect(out).toEqual(["OK"]);
    expect(facade.sends).toEqual([
      { surfaceId: facade.workspaces[0]!.surfaces[1]!.id, text: "review please", raw: false, submit: true },
    ]);
  });

  it("requires text", async () => {
    const { code, errs } = await run(["send"]);
    expect(code).toBe(1);
    expect(errs[0]).toBe("send requires text");
  });
});

describe("reorder-workspace(s) (sort the sidebar, e.g. by urgency)", () => {
  const titles = () => facade.workspaces.map((ws) => ws.title);
  beforeEach(() => {
    facade.workspaces.push(
      { ...facade.workspaces[1]!, id: "8C1E4F3A-0000-4000-8000-000000000003", title: "ops", surfaces: [] },
    );
  });

  it("moves one workspace to an index, or after another, by index or ref", async () => {
    await run(["list-workspaces"]); // mint refs
    let r = await run(["reorder-workspace", "--workspace", "2", "--index", "0"]);
    expect(r.code).toBe(0);
    expect(titles()).toEqual(["ops", "main", "docs"]);
    expect(r.out[0]).toMatch(/^OK workspace=workspace:\d+ window=window:\d+ index=0$/);
    r = await run(["reorder-workspace", "0", "--after", "2"]);
    expect(r.code).toBe(0);
    expect(titles()).toEqual(["main", "docs", "ops"]);
  });

  it("puts the listed workspaces first, in order, and keeps the rest after them", async () => {
    const r = await run(["reorder-workspaces", "--order", "2,1"]);
    expect(r.code).toBe(0);
    expect(titles()).toEqual(["ops", "docs", "main"]);
    expect(r.out).toHaveLength(2);
  });

  it("--dry-run reports the plan without moving anything", async () => {
    const r = await run(["reorder-workspaces", "--order", "2", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatch(/^OK plan workspace=.* index=0$/);
    expect(titles()).toEqual(["main", "docs", "ops"]);
  });

  it("rejects a workspace listed twice and a missing --order", async () => {
    expect((await run(["reorder-workspaces", "--order", "1,1"])).code).toBe(1);
    expect((await run(["reorder-workspaces"])).errs[0]).toMatch(/requires --order/);
    expect(titles()).toEqual(["main", "docs", "ops"]);
  });
});

describe("notify", () => {
  it("sends notification.create and surfaces method_not_found pre-M3", async () => {
    // Server handling lands M3; the CLI sends the request regardless.
    const { code, errs } = await run([
      "notify",
      "--title",
      "Build done",
      "--body",
      "All green",
    ]);
    expect(code).toBe(1);
    expect(errs[0]).toContain("Unknown method");
  });

  it("succeeds once a notification.create handler exists", async () => {
    const received: JsonObject[] = [];
    server.register("notification.create", (params) => {
      received.push(params);
      return ok({ notification_id: "7ED5F805-CC6F-4B06-9701-AC798F63E209" });
    });
    await run(["list-workspaces"]);
    const { code, out } = await run([
      "notify",
      "--title",
      "Build done",
      "--subtitle",
      "ci",
      "--body",
      "All green",
      "--workspace",
      "workspace:1",
    ]);
    expect(code).toBe(0);
    expect(out).toEqual(["OK"]);
    expect(received[0]).toMatchObject({
      title: "Build done",
      subtitle: "ci",
      body: "All green",
      workspace_id: "workspace:1",
    });
  });

  it("defaults title/subtitle/body like upstream", async () => {
    const received: JsonObject[] = [];
    server.register("notification.create", (params) => {
      received.push(params);
      return ok({});
    });
    const { code } = await run(["notify"]);
    expect(code).toBe(0);
    expect(received[0]).toMatchObject({ title: "Notification", subtitle: "", body: "" });
  });
});

describe("exit codes and failures", () => {
  it("exits 1 for an unknown command without connecting", async () => {
    const captured = makeIO();
    const code = await runCli(["definitely-not-a-verb"], captured.io, () => {
      throw new Error("should not connect");
    });
    expect(code).toBe(1);
    expect(captured.errs[0]).toContain("Unknown command: definitely-not-a-verb");
  });

  it("exits 1 when the socket is unreachable", async () => {
    const captured = makeIO();
    const code = await runCli(
      ["--socket", "/tmp/definitely-missing-cwinmux.sock", "ping"],
      captured.io,
      clientFactory,
    );
    expect(code).toBe(1);
    expect(captured.errs.length).toBeGreaterThan(0);
  });

  it("fails before socket commands on a CMUX_SOCKET_PATH/CMUX_SOCKET conflict", async () => {
    const captured = makeIO({ CMUX_SOCKET_PATH: "/a", CMUX_SOCKET: "/b" });
    const code = await runCli(["ping"], captured.io, () => {
      throw new Error("should not connect");
    });
    expect(code).toBe(1);
    expect(captured.errs[0]).toContain("CMUX_SOCKET_PATH and CMUX_SOCKET differ");
  });

  it("resolves the socket from CWINMUX_SOCKET_PATH", async () => {
    const captured = makeIO({ CWINMUX_SOCKET_PATH: socketRef });
    const code = await runCli(["ping"], captured.io, clientFactory);
    expect(code).toBe(0);
    expect(captured.out).toEqual(["PONG"]);
  });
});

describe("password (TCP-mode) plumbing", () => {
  it("authenticates with --password against a password-gated server", async () => {
    const gated = new ControlServer({
      password: "pw1",
      requireAuthForLocalTransports: true,
    });
    attachFacade(gated, new InMemoryFacade({ eventBus: gated.events }));
    const name = `cwinmux-cli-gated-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    const gatedRef = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
    await gated.listen(gatedRef);
    try {
      const denied = makeIO();
      const deniedCode = await runCli(
        ["--socket", gatedRef, "list-workspaces"],
        denied.io,
        clientFactory,
      );
      expect(deniedCode).toBe(1);
      expect(denied.errs[0]).toContain("Authentication required");

      const granted = makeIO();
      const grantedCode = await runCli(
        ["--socket", gatedRef, "--password", "pw1", "list-workspaces"],
        granted.io,
        clientFactory,
      );
      expect(grantedCode).toBe(0);
      expect(granted.out[0]).toContain("workspace:1");

      const env = makeIO({ CMUX_SOCKET_PASSWORD: "pw1" });
      const envCode = await runCli(["--socket", gatedRef, "ping"], env.io, clientFactory);
      expect(envCode).toBe(0);
      expect(env.out).toEqual(["PONG"]);
    } finally {
      await gated.close();
    }
  });
});

describe("rename-tab", () => {
  it("names the caller's own pane by default, and --clear goes back to auto", async () => {
    const calls: JsonObject[] = [];
    server.register("surface.rename", (params) => { calls.push(params); return ok({ surface_id: params["surface_id"] ?? null }); });
    const surfaceId = facade.workspaces[0]!.surfaces[0]!.id;
    const first = await run(["rename-tab", "แชท", "cmux", "หาย"], { CMUX_SURFACE_ID: surfaceId });
    expect(first.code).toBe(0);
    expect(calls[0]).toEqual({ surface_id: surfaceId, name: "แชท cmux หาย" });
    await run(["rename-tab", "--clear"], { CMUX_SURFACE_ID: surfaceId });
    expect(calls[1]).toEqual({ surface_id: surfaceId, name: "" });
    expect((await run(["rename-tab"], {})).code).not.toBe(0);
  });
});

describe("switch-account", () => {
  it("asks the app to move the pane's chat to the named account", async () => {
    const calls: JsonObject[] = [];
    server.register("agent.switch_account", (params) => { calls.push(params); return ok({ surface_id: "surface:9", account: "Claude A" }); });
    const done = await run(["switch-account", "--surface", "surface:9", "--account", "Claude A"], {});
    expect(done.code).toBe(0);
    expect(calls[0]).toMatchObject({ account: "Claude A" });
    expect((await run(["switch-account", "--surface", "surface:9"], {})).code).not.toBe(0);
  });
});

describe("delegate", () => {
  it("passes --agent codex through, and leaves it out by default", async () => {
    const calls: JsonObject[] = [];
    server.register("agent.delegate", (params) => { calls.push(params); return ok({ account: "Codex", surface_id: "surface:9", reason: "first Codex account" }); });
    const codex = await run(["delegate", "--task", "fix it", "--agent", "codex", "--down"], {});
    expect(codex.code).toBe(0);
    expect(calls[0]).toEqual({ account: "auto", task: "fix it", agent: "codex", down: true });
    await run(["delegate", "--task", "fix it"], {});
    expect(calls[1]).toEqual({ account: "auto", task: "fix it" });
  });
});
