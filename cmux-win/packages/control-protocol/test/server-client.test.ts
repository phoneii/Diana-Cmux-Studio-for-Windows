import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ControlClient, ControlClientError } from "../src/client/control-client.js";
import { attachFacade } from "../src/facade/app-facade.js";
import { InMemoryFacade } from "../src/facade/in-memory-facade.js";
import { ControlServer } from "../src/server/control-server.js";
import type { JsonObject } from "../src/wire/json.js";

let cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) {
    await cleanup();
  }
  cleanups = [];
});

function socketPath(): string {
  const name = `cwinmux-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  return process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
}

async function startServer(options: { password?: string } = {}) {
  const server = new ControlServer(
    options.password !== undefined ? { password: options.password } : {},
  );
  const facade = new InMemoryFacade({ eventBus: server.events });
  attachFacade(server, facade);
  const ref = socketPath();
  await server.listen(ref);
  cleanups.push(() => server.close());
  return { server, facade, ref };
}

async function connectClient(ref: string, password?: string) {
  const client = await ControlClient.connect(
    ref,
    password !== undefined ? { password } : {},
  );
  cleanups.push(() => client.close());
  return client;
}

describe("unix-socket server ↔ client", () => {
  it("answers system.ping with {pong:true}", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    expect(await client.request("system.ping")).toEqual({ pong: true });
  });

  it("answers v1 ping with PONG", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    expect(await client.sendV1("ping")).toBe("PONG");
  });

  it("rejects an unknown v2 method with the upstream error shape", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    const envelope = await client.requestRaw("no.such.method");
    expect(envelope["ok"]).toBe(false);
    expect(envelope["error"]).toEqual({ code: "method_not_found", message: "Unknown method" });
  });

  it("rejects an unknown v1 command with the upstream string", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    expect(await client.sendV1("frobnicate now")).toBe(
      "ERROR: Unknown command 'frobnicate'. Use 'help' for available commands.",
    );
  });

  it("returns parse-defect responses for malformed request lines", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    const missingMethod = await client.sendV1('{"id":"m1"}');
    expect(JSON.parse(missingMethod)).toEqual({
      id: "m1",
      ok: false,
      error: { code: "invalid_request", message: "Missing method" },
    });
  });

  it("lists workspaces with the upstream field names", async () => {
    const { ref, facade } = await startServer();
    const client = await connectClient(ref);
    const result = await client.request("workspace.list");
    expect(result["window_id"]).toBe(facade.windowId);
    expect(result["window_ref"]).toBe("window:1");
    const rows = result["workspaces"] as JsonObject[];
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row["ref"]).toBe("workspace:1");
    expect(row["selected"]).toBe(true);
    expect(row["pinned"]).toBe(false);
    expect(Object.keys(row)).toContain("listening_ports");
    expect(Object.keys(row)).toContain("latest_submitted_at");
  });

  it("runs the workspace lifecycle: create → select → close", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    // Mint the seed workspace's ref first (refs mint lazily in payload order,
    // exactly like the upstream handle registry).
    await client.request("workspace.list");
    const created = await client.request("workspace.create", { title: "build" });
    expect(created["workspace_ref"]).toBe("workspace:2");
    expect(created["title"]).toBe("build");

    const selected = await client.request("workspace.select", { workspace_id: "workspace:1" });
    expect(selected["workspace_ref"]).toBe("workspace:1");

    const closed = await client.request("workspace.close", {
      workspace_id: created["workspace_id"] as string,
    });
    expect(closed["workspace_ref"]).toBe("workspace:2");

    await expect(
      client.request("workspace.select", { workspace_id: created["workspace_id"] as string }),
    ).rejects.toMatchObject({ code: "not_found", message: "Workspace not found" });
  });

  it("sends text to a surface and records it in the facade", async () => {
    const { ref, facade } = await startServer();
    const client = await connectClient(ref);
    const surfaces = await client.request("surface.list");
    const surfaceRef = (surfaces["surfaces"] as JsonObject[])[0]!["ref"] as string;
    const sent = await client.request("surface.send_text", {
      surface_id: surfaceRef,
      text: "echo hi\n",
    });
    expect(sent["surface_ref"]).toBe(surfaceRef);
    expect(facade.sends).toEqual([
      { surfaceId: facade.workspaces[0]!.surfaces[0]!.id, text: "echo hi\n", raw: false },
    ]);
  });

  it("rejects send without text using the upstream message", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    await expect(client.request("surface.send_text", {})).rejects.toMatchObject({
      code: "invalid_params",
      message: "Missing text",
    });
  });

  it("handles concurrent pipelined requests with id correlation", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    const results = await Promise.all([
      client.request("system.ping"),
      client.request("workspace.list"),
      client.request("system.capabilities"),
      client.request("system.ping"),
    ]);
    expect(results[0]).toEqual({ pong: true });
    expect(Array.isArray(results[1]!["workspaces"])).toBe(true);
    expect(results[2]!["methods"]).toContain("workspace.list");
    expect(results[2]!["methods"]).toContain("events.stream");
    expect(results[3]).toEqual({ pong: true });
  });

  it("serves concurrent connections", async () => {
    const { ref } = await startServer();
    const clients = await Promise.all([connectClient(ref), connectClient(ref), connectClient(ref)]);
    const results = await Promise.all(clients.map((c) => c.request("system.ping")));
    for (const result of results) expect(result).toEqual({ pong: true });
  });

  it("rejects oversized request lines and closes the connection", async () => {
    const facade = new InMemoryFacade();
    const server = new ControlServer({ maxLineBytes: 512 });
    attachFacade(server, facade);
    const ref = socketPath();
    await server.listen(ref);
    cleanups.push(() => server.close());

    const raw = net.connect({ path: ref });
    await new Promise<void>((resolve) => raw.once("connect", resolve));
    const received: Buffer[] = [];
    raw.on("data", (chunk: Buffer) => received.push(chunk));
    const closed = new Promise<void>((resolve) => raw.once("close", resolve));
    raw.write(
      JSON.stringify({ id: "big", method: "system.ping", params: { pad: "x".repeat(4096) } }) +
        "\n",
    );
    await closed;
    const text = Buffer.concat(received).toString("utf8").trim();
    expect(JSON.parse(text)).toEqual({
      id: null,
      ok: false,
      error: { code: "invalid_request", message: "Line too long" },
    });
  });

  it("delivers events over events.stream: ack, replay, then live", async () => {
    const { ref, server, facade } = await startServer();
    // Retained event before subscribing (replay).
    server.events.emit({
      name: "workspace.created",
      category: "workspace",
      source: "workspace.lifecycle",
      workspaceId: facade.workspaces[0]!.id,
    });

    const streamClient = await connectClient(ref);
    const frames: JsonObject[] = [];
    let sawLive: (() => void) | undefined;
    const live = new Promise<void>((resolve) => {
      sawLive = resolve;
    });
    streamClient.streamEvents({ after_seq: 0, categories: ["workspace"] }, (frame) => {
      frames.push(frame);
      if (frame["type"] === "event" && frame["name"] === "workspace.selected") sawLive!();
    });

    // Give the subscription a beat to attach, then trigger a live event
    // through a normal command on a second connection.
    const commandClient = await connectClient(ref);
    await commandClient.request("workspace.create", { title: "second" });
    // workspace.create emits workspace.created; select emits workspace.selected.
    await commandClient.request("workspace.select", { workspace_id: "workspace:1" });
    await live;

    expect(frames[0]!["type"]).toBe("ack");
    expect(frames[0]!["protocol"]).toBe("cmux-events");
    expect((frames[0]!["resume"] as JsonObject)["gap"]).toBe(false);
    const eventNames = frames
      .filter((frame) => frame["type"] === "event")
      .map((frame) => frame["name"]);
    expect(eventNames[0]).toBe("workspace.created"); // replayed
    expect(eventNames).toContain("workspace.selected"); // live
    const seqs = frames
      .filter((frame) => frame["type"] === "event")
      .map((frame) => frame["seq"] as number);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
  });
});

describe("password auth (TCP-mode gate)", () => {
  // Port 0 is rejected by the ref parser (mirrors upstream: an explicit port
  // is required), so pick a free ephemeral port from the OS first.
  async function startTcp(password?: string) {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const facade = new InMemoryFacade();
    const server = new ControlServer(password !== undefined ? { password } : {});
    attachFacade(server, facade);
    await server.listen(`127.0.0.1:${port}`);
    cleanups.push(() => server.close());
    return { ref: `127.0.0.1:${port}`, facade };
  }

  it("refuses to listen on TCP without a password", async () => {
    const server = new ControlServer();
    await expect(server.listen("127.0.0.1:59999")).rejects.toThrow(/password/i);
  });

  it("gates every command until auth.login succeeds", async () => {
    const { ref } = await startTcp("s3cret");
    const client = await connectClient(ref);
    const envelope = await client.requestRaw("system.ping");
    expect(envelope["ok"]).toBe(false);
    expect((envelope["error"] as JsonObject)["code"]).toBe("auth_required");
    expect((envelope["error"] as JsonObject)["message"]).toBe(
      "Authentication required. Send auth <password> first.",
    );

    const login = await client.request("auth.login", { password: "s3cret" });
    expect(login).toEqual({ authenticated: true });
    expect(await client.request("system.ping")).toEqual({ pong: true });
  });

  it("rejects a wrong password with auth_failed", async () => {
    const { ref } = await startTcp("s3cret");
    const client = await connectClient(ref);
    await expect(client.request("auth.login", { password: "wrong" })).rejects.toMatchObject({
      code: "auth_failed",
      message: "Invalid password",
    });
    // Still gated afterwards.
    const envelope = await client.requestRaw("workspace.list");
    expect((envelope["error"] as JsonObject)["code"]).toBe("auth_required");
  });

  it("rejects auth.login without params.password", async () => {
    const { ref } = await startTcp("s3cret");
    const client = await connectClient(ref);
    await expect(client.request("auth.login", {})).rejects.toMatchObject({
      code: "invalid_params",
      message: "auth.login requires params.password",
    });
  });

  it("supports the v1 auth handshake", async () => {
    const { ref } = await startTcp("s3cret");
    const client = await connectClient(ref);
    expect(await client.sendV1("ping")).toBe(
      "ERROR: Authentication required — send auth <password> first",
    );
    expect(await client.sendV1("auth nope")).toBe("ERROR: Invalid password");
    expect(await client.sendV1("auth")).toBe("ERROR: Missing password. Usage: auth <password>");
    expect(await client.sendV1("auth s3cret")).toBe("OK: Authenticated");
    expect(await client.sendV1("ping")).toBe("PONG");
  });

  it("authenticates transparently via the client password option", async () => {
    const { ref } = await startTcp("s3cret");
    const client = await connectClient(ref, "s3cret");
    expect(await client.request("system.ping")).toEqual({ pong: true });
  });

  it("fails the connect when the client password is wrong", async () => {
    const { ref } = await startTcp("s3cret");
    await expect(ControlClient.connect(ref, { password: "bad" })).rejects.toMatchObject({
      code: "auth_failed",
    });
  });

  it("acks auth.login on a non-password unix socket with required:false", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    expect(await client.request("auth.login", {})).toEqual({
      authenticated: true,
      required: false,
    });
  });
});

describe("ControlClientError", () => {
  it("carries code, message, and data", async () => {
    const { ref } = await startServer();
    const client = await connectClient(ref);
    try {
      await client.request("workspace.select", { workspace_id: "workspace:99" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ControlClientError);
      const clientError = error as ControlClientError;
      expect(clientError.code).toBe("not_found");
      expect(clientError.data).toMatchObject({ workspace_id: "workspace:99" });
    }
  });
});
