/**
 * `runCli` — the pure, injectable CLI entry (argv + io + client factory →
 * exit code). The bin wrapper wires the real process/io/client around it.
 *
 * Behavior follows docs/cli-contract.md conventions: global options, env
 * resolution (`CMUX_*` first, `CWINMUX_*` aliases), ref/index/UUID handles,
 * `--json` / `--id-format` presentation, and no-socket verbs.
 */
import { resolve as resolvePath } from "node:path";
import {
  isUuid,
  resolveSocketPassword,
  resolveSocketRefFromEnv,
  type JsonObject,
  type JsonValue,
} from "@cmux-win/control-protocol";
import {
  parseFlag,
  parseGlobalArgs,
  parseOption,
  parseRepeatedOption,
  unescapeSendText,
  type IdFormat,
  type ParsedGlobalArgs,
} from "./args.js";
import { CLIError } from "./errors.js";
import { formatIDs, jsonString, textHandle } from "./format.js";
import { HELP_TEXT, USAGE, VERSION, WELCOME_TEXT, versionText } from "./help.js";
import type { ClientFactory, CliClient, CliIO } from "./io.js";
import { normalizeSurfaceHandle, normalizeWorkspaceHandle } from "./refs.js";

export { VERSION };

const NO_SOCKET_COMMANDS = new Set(["help", "version", "welcome"]);

interface CommandContext {
  readonly io: CliIO;
  readonly client: CliClient;
  readonly json: boolean;
  readonly idFormat: IdFormat;
  readonly window: string | undefined;
}

/** Runs the CLI. Returns the process exit code. */
export async function runCli(
  argv: readonly string[],
  io: CliIO,
  clientFactory: ClientFactory,
): Promise<number> {
  let parsed: ParsedGlobalArgs;
  try {
    parsed = parseGlobalArgs(argv);
  } catch (error) {
    return fail(io, error);
  }

  // No-socket dispatch first (contract: help/version/welcome never connect).
  if (parsed.wantsVersion || parsed.command === "version") {
    io.stdout(versionText());
    return 0;
  }
  if (parsed.wantsHelp || parsed.command === undefined || parsed.command === "help") {
    io.stdout(HELP_TEXT);
    return parsed.command === undefined && !parsed.wantsHelp && argv.length > 0 ? 1 : 0;
  }

  const command = parsed.command;
  const wantsCommandHelp = parsed.commandArgs.includes("--")
    ? parsed.commandArgs.slice(0, parsed.commandArgs.indexOf("--")).includes("--help")
    : parsed.commandArgs.includes("--help");
  if (wantsCommandHelp) {
    const usage = USAGE[command];
    if (usage !== undefined) {
      io.stdout(usage);
      return 0;
    }
  }

  if (command === "welcome") {
    io.stdout(WELCOME_TEXT);
    return 0;
  }

  if (!isKnownCommand(command)) {
    io.stderr(`Unknown command: ${command}. Run 'cmux-win help' for usage.`);
    return 1;
  }

  // Socket resolution (env conflicts fail before connecting; contract :51).
  let socketRef = parsed.socket;
  if (socketRef === undefined) {
    const resolution = resolveSocketRefFromEnv(io.env);
    if (resolution.conflict !== undefined) {
      io.stderr(resolution.conflict);
      return 1;
    }
    socketRef = resolution.ref;
  }
  if (socketRef === undefined) {
    const platform = io.platform ?? process.platform;
    if (platform === "win32") {
      socketRef = "\\\\.\\pipe\\cwinmux";
    } else {
      io.stderr(
        "No socket path. Use --socket <path> or set CMUX_SOCKET_PATH (CWINMUX_SOCKET_PATH).",
      );
      return 1;
    }
  }
  const password = resolveSocketPassword(io.env, parsed.password);

  let client: CliClient;
  try {
    client = await clientFactory(socketRef, password !== undefined ? { password } : {});
  } catch (error) {
    return fail(io, error);
  }

  const context: CommandContext = {
    io,
    client,
    json: parsed.json,
    idFormat: parsed.idFormat,
    window: parsed.window,
  };

  try {
    await dispatch(command, [...parsed.commandArgs], context);
    return 0;
  } catch (error) {
    return fail(io, error);
  } finally {
    client.close();
  }
}

function isKnownCommand(command: string): boolean {
  return NO_SOCKET_COMMANDS.has(command) || command in VERB_TABLE;
}

function fail(io: CliIO, error: unknown): number {
  if (error instanceof CLIError) {
    io.stderr(error.message);
    return error.exitCode;
  }
  io.stderr(error instanceof Error ? error.message : String(error));
  return 1;
}

// MARK: - Verbs

type Verb = (args: string[], context: CommandContext) => Promise<void>;

const VERB_TABLE: Record<string, Verb> = {
  ping: runPing,
  identify: runIdentify,
  capabilities: runCapabilities,
  "list-workspaces": runListWorkspaces,
  "new-workspace": runNewWorkspace,
  "select-workspace": runSelectWorkspace,
  "close-workspace": runCloseWorkspace,
  "reorder-workspace": runReorderWorkspace,
  "reorder-workspaces": runReorderWorkspaces,
  "list-surfaces": runListSurfaces,
  send: runSend,
  notify: runNotify,
  wsl: runWsl,
  hooks: runHooks,
  "claude-teams": runClaudeTeams,
  delegate: runDelegate,
  "pick-account": runPickAccount,
  "close-surface": runCloseSurface,
  "switch-account": runSwitchAccount,
  "rename-tab": runRenameTab,
  "rename-surface": runRenameTab,
  team: runTeam,
  browser: runBrowser,
  markdown: runMarkdown,
  diff: runDiff,
  config: runConfig,
  settings: runSettings,
  events: runEvents,
  "reload-config": runReloadConfig,
  top: runTop,
  layout: runLayout,
};

async function dispatch(command: string, args: string[], context: CommandContext): Promise<void> {
  const verb = VERB_TABLE[command];
  if (verb === undefined) {
    throw new CLIError(`Unknown command: ${command}`);
  }
  await verb(args, context);
}

async function runPing(_args: string[], context: CommandContext): Promise<void> {
  // Upstream sends the v1 `ping` and prints the raw reply (CLI/cmux.swift:3584).
  const response = await context.client.sendV1("ping");
  if (response.startsWith("ERROR:")) {
    throw new CLIError(response);
  }
  context.io.stdout(response);
}

async function runIdentify(args: string[], context: CommandContext): Promise<void> {
  const { value: workspaceArg, rest: rest0 } = parseOption(args, "--workspace");
  const { value: surfaceArg, rest: rest1 } = parseOption(rest0, "--surface");
  const { value: windowArg, rest: rest2 } = parseOption(rest1, "--window");
  const { present: noCaller } = parseFlag(rest2, "--no-caller");

  const params: JsonObject = {};
  const windowHandle = windowArg ?? context.window;
  if (windowHandle !== undefined) {
    params["window_id"] = windowHandle;
  }
  if (!noCaller) {
    // Caller context defaults from the cmux terminal env (contract :53-54).
    const envWorkspace =
      windowHandle === undefined ? context.io.env["CMUX_WORKSPACE_ID"] : undefined;
    const envSurface =
      windowHandle === undefined && workspaceArg === undefined
        ? context.io.env["CMUX_SURFACE_ID"]
        : undefined;
    const workspaceRaw = workspaceArg ?? envWorkspace;
    const surfaceRaw = surfaceArg ?? envSurface;
    const caller: JsonObject = {};
    if (workspaceRaw !== undefined && (isUuid(workspaceRaw) || workspaceArg !== undefined)) {
      const workspaceId = await normalizeWorkspaceHandle(workspaceRaw, context.client);
      if (workspaceId !== undefined) caller["workspace_id"] = workspaceId;
    }
    if (surfaceRaw !== undefined && (isUuid(surfaceRaw) || surfaceArg !== undefined)) {
      const surfaceId = await normalizeSurfaceHandle(
        surfaceRaw,
        context.client,
        typeof caller["workspace_id"] === "string" ? (caller["workspace_id"] as string) : undefined,
      );
      if (surfaceId !== undefined) caller["surface_id"] = surfaceId;
    }
    if (Object.keys(caller).length > 0) {
      params["caller"] = caller;
    }
  }

  const result = await context.client.request("system.identify", params);
  // identify always prints JSON (CLI/cmux.swift:4270-4271).
  context.io.stdout(jsonString(formatIDs(result, context.idFormat)));
}

async function runCapabilities(_args: string[], context: CommandContext): Promise<void> {
  const result = await context.client.request("system.capabilities");
  context.io.stdout(jsonString(result));
}

async function runListWorkspaces(args: string[], context: CommandContext): Promise<void> {
  const { value: windowArg } = parseOption(args, "--window");
  const params: JsonObject = {};
  const windowHandle = windowArg ?? context.window;
  if (windowHandle !== undefined) params["window_id"] = windowHandle;

  const payload = await context.client.request("workspace.list", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  // Text format per upstream runWorkspaceListCommand (CLI/cmux.swift:7352+).
  const workspaces = Array.isArray(payload["workspaces"])
    ? (payload["workspaces"] as JsonObject[])
    : [];
  if (workspaces.length === 0) {
    context.io.stdout("No workspaces");
    return;
  }
  for (const workspace of workspaces) {
    const selected = workspace["selected"] === true;
    const handle = textHandle(workspace, context.idFormat);
    const title = typeof workspace["title"] === "string" ? (workspace["title"] as string) : "";
    let remoteTag = "";
    const remote = workspace["remote"];
    if (typeof remote === "object" && remote !== null && !Array.isArray(remote)) {
      const remoteObject = remote as JsonObject;
      if (remoteObject["enabled"] === true) {
        const transport =
          typeof remoteObject["transport"] === "string"
            ? (remoteObject["transport"] as string)
            : "remote";
        const state =
          typeof remoteObject["state"] === "string" ? (remoteObject["state"] as string) : "unknown";
        remoteTag = `  [${transport}:${state}]`;
      }
    }
    const prefix = selected ? "* " : "  ";
    const selTag = selected ? "  [selected]" : "";
    const titlePart = title.length === 0 ? "" : `  ${title}`;
    context.io.stdout(`${prefix}${handle}${titlePart}${remoteTag}${selTag}`);
  }
}

async function runNewWorkspace(args: string[], context: CommandContext): Promise<void> {
  const { value: title, rest: rest0 } = parseOption(args, "--title");
  const { value: cwd, rest: rest1 } = parseOption(rest0, "--cwd");
  const { value: command, rest: rest2 } = parseOption(rest1, "--command");
  const { value: description, rest: rest3 } = parseOption(rest2, "--description");
  const { values: envPairs } = parseRepeatedOption(rest3, "--env");

  const params: JsonObject = {};
  if (title !== undefined) params["title"] = title;
  if (cwd !== undefined) params["cwd"] = cwd;
  if (command !== undefined) params["command"] = command;
  if (description !== undefined) params["description"] = description;
  if (envPairs.length > 0) {
    const workspaceEnv: JsonObject = {};
    for (const pair of envPairs) {
      const eq = pair.indexOf("=");
      if (eq <= 0) {
        throw new CLIError(`--env expects KEY=VALUE, got '${pair}'`);
      }
      workspaceEnv[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
    params["workspace_env"] = workspaceEnv;
  }

  const payload = await context.client.request("workspace.create", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  context.io.stdout(textHandle(payload, context.idFormat, "workspace"));
}

async function runSelectWorkspace(args: string[], context: CommandContext): Promise<void> {
  await runWorkspaceMutation("workspace.select", "select-workspace", args, context);
}

async function runCloseWorkspace(args: string[], context: CommandContext): Promise<void> {
  await runWorkspaceMutation("workspace.close", "close-workspace", args, context);
}

// Upstream CLI/cmux.swift runReorderWorkspace / runReorderWorkspaces (`workspace.reorder`,
// `workspace.reorder_many`): lets an AI sort the sidebar, e.g. by urgency.
async function runReorderWorkspace(args: string[], context: CommandContext): Promise<void> {
  const { value: workspaceArg, rest: r0 } = parseOption(args, "--workspace");
  const { value: indexArg, rest: r1 } = parseOption(r0, "--index");
  const { value: beforeArg, rest: r2 } = parseOption(r1, "--before");
  const { value: beforeAlias, rest: r3 } = parseOption(r2, "--before-workspace");
  const { value: afterArg, rest: r4 } = parseOption(r3, "--after");
  const { value: afterAlias, rest: r5 } = parseOption(r4, "--after-workspace");
  const { value: windowArg, rest: r6 } = parseOption(r5, "--window");
  const { present: dryRun, rest: r7 } = parseFlag(r6, "--dry-run");
  const raw = workspaceArg ?? r7.filter((t) => t !== "--")[0];
  if (raw === undefined) throw new CLIError("reorder-workspace requires --workspace <id|ref|index>");
  const windowHandle = windowArg ?? context.window;
  const params: JsonObject = { workspace_id: (await normalizeWorkspaceHandle(raw, context.client, windowHandle)) ?? raw };
  const before = await normalizeWorkspaceHandle(beforeArg ?? beforeAlias, context.client, windowHandle);
  const after = await normalizeWorkspaceHandle(afterArg ?? afterAlias, context.client, windowHandle);
  if (before !== undefined) params["before_workspace_id"] = before;
  if (after !== undefined) params["after_workspace_id"] = after;
  if (indexArg !== undefined) {
    const index = Number(indexArg);
    if (!Number.isInteger(index)) throw new CLIError("--index must be an integer");
    params["index"] = index;
  }
  if (windowHandle !== undefined) params["window_id"] = windowHandle;
  if (dryRun) params["dry_run"] = true;
  const payload = await context.client.request("workspace.reorder", params);
  printReorder(payload, dryRun, context);
}

async function runReorderWorkspaces(args: string[], context: CommandContext): Promise<void> {
  const { value: orderArg, rest: r0 } = parseOption(args, "--order");
  const { value: windowArg, rest: r1 } = parseOption(r0, "--window");
  const { present: dryRun } = parseFlag(r1, "--dry-run");
  if (orderArg === undefined) throw new CLIError("reorder-workspaces requires --order <id|ref|index>,<id|ref|index>,...");
  const refs = orderArg.split(",").map((r) => r.trim());
  if (refs.some((r) => r.length === 0)) throw new CLIError("reorder-workspaces --order cannot contain empty workspace refs");
  const windowHandle = windowArg ?? context.window;
  const ids: string[] = [];
  for (const ref of refs) {
    const id = await normalizeWorkspaceHandle(ref, context.client, windowHandle);
    if (id === undefined) throw new CLIError(`Workspace not found: ${ref}`);
    ids.push(id);
  }
  const params: JsonObject = { workspace_ids: ids };
  if (windowHandle !== undefined) params["window_id"] = windowHandle;
  if (dryRun) params["dry_run"] = true;
  const payload = await context.client.request("workspace.reorder_many", params);
  printReorder(payload, dryRun, context);
}

/** One line per moved workspace, upstream's `OK [plan ]workspace=… window=… index=…`. */
function printReorder(payload: JsonObject, dryRun: boolean, context: CommandContext): void {
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  const items = Array.isArray(payload["plan"]) ? (payload["plan"] as JsonObject[]) : [payload];
  for (const item of items) {
    const ws = textHandle(item, context.idFormat, "workspace") || "unknown";
    const win = textHandle(item, context.idFormat, "window") || "unknown";
    const index = item["to_index"] ?? item["index"] ?? "?";
    context.io.stdout(`OK ${dryRun ? "plan " : ""}workspace=${ws} window=${win} index=${String(index)}`);
  }
}

async function runWorkspaceMutation(
  method: string,
  commandName: string,
  args: string[],
  context: CommandContext,
): Promise<void> {
  const { value: workspaceArg, rest } = parseOption(args, "--workspace");
  const positional = rest.filter((token) => token !== "--");
  const raw = workspaceArg ?? positional[0];
  if (raw === undefined) {
    throw new CLIError(`${commandName} requires --workspace <id|ref|index>`);
  }
  const workspaceId = await normalizeWorkspaceHandle(raw, context.client, context.window);
  const params: JsonObject = { workspace_id: workspaceId ?? raw };
  if (context.window !== undefined) params["window_id"] = context.window;
  const payload = await context.client.request(method, params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  context.io.stdout("OK");
}

async function runListSurfaces(args: string[], context: CommandContext): Promise<void> {
  const { value: workspaceArg } = parseOption(args, "--workspace");
  const params: JsonObject = {};
  const workspaceRaw = workspaceArg ?? context.io.env["CMUX_WORKSPACE_ID"];
  if (workspaceRaw !== undefined) {
    const workspaceId = await normalizeWorkspaceHandle(workspaceRaw, context.client);
    if (workspaceId !== undefined) params["workspace_id"] = workspaceId;
  }

  const payload = await context.client.request("surface.list", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  const surfaces = Array.isArray(payload["surfaces"])
    ? (payload["surfaces"] as JsonObject[])
    : [];
  if (surfaces.length === 0) {
    context.io.stdout("No surfaces");
    return;
  }
  for (const surface of surfaces) {
    const focused = surface["focused"] === true;
    const handle = textHandle(surface, context.idFormat);
    const type = typeof surface["type"] === "string" ? (surface["type"] as string) : "";
    const title = typeof surface["title"] === "string" ? (surface["title"] as string) : "";
    const prefix = focused ? "* " : "  ";
    const titlePart = title.length === 0 ? "" : `  ${title}`;
    const focusTag = focused ? "  [focused]" : "";
    context.io.stdout(`${prefix}${handle}  ${type}${titlePart}${focusTag}`);
  }
}

async function runSend(args: string[], context: CommandContext): Promise<void> {
  const { value: workspaceArg, rest: rest0 } = parseOption(args, "--workspace");
  const { value: surfaceArg, rest: rest1 } = parseOption(rest0, "--surface");
  const { value: windowArg, rest: rest1b } = parseOption(rest1, "--window");
  // `--submit`: one AI message, submitted on its own (the app presses Enter once the text has
  // landed) and held back while the owner has unsent text in that pane.
  const { present: submit, rest: rest2 } = parseFlag(rest1b, "--submit");

  // Text = remaining tokens (after a bare `--`, everything is payload).
  const textTokens = rest2[0] === "--" ? rest2.slice(1) : rest2;
  const rawText = textTokens.join(" ");
  if (rawText.length === 0) {
    throw new CLIError("send requires text");
  }
  const text = unescapeSendText(rawText);

  // Caller-context defaults from the cmux terminal env (contract :53-54).
  const envWorkspace =
    workspaceArg === undefined && windowArg === undefined && context.window === undefined
      ? context.io.env["CMUX_WORKSPACE_ID"]
      : undefined;
  const envSurface =
    surfaceArg === undefined && workspaceArg === undefined && windowArg === undefined &&
    context.window === undefined
      ? context.io.env["CMUX_SURFACE_ID"]
      : undefined;

  const params: JsonObject = { text };
  if (submit) params["submit"] = true;
  const windowHandle = windowArg ?? context.window;
  if (windowHandle !== undefined) params["window_id"] = windowHandle;
  const workspaceRaw = workspaceArg ?? envWorkspace;
  const workspaceId =
    workspaceRaw !== undefined
      ? await normalizeWorkspaceHandle(workspaceRaw, context.client, windowHandle)
      : undefined;
  if (workspaceId !== undefined) params["workspace_id"] = workspaceId;
  const surfaceRaw = surfaceArg ?? envSurface;
  const surfaceId =
    surfaceRaw !== undefined
      ? await normalizeSurfaceHandle(surfaceRaw, context.client, workspaceId)
      : undefined;
  if (surfaceId !== undefined) params["surface_id"] = surfaceId;

  const payload = await context.client.request("surface.send_text", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  if (submit && payload["queued"] === true) {
    const waiting = typeof payload["waiting"] === "number" ? payload["waiting"] : 1;
    context.io.stdout(`QUEUED (${waiting} waiting): the owner is typing in that pane; it is sent when they finish`);
    return;
  }
  context.io.stdout("OK");
}

async function runNotify(args: string[], context: CommandContext): Promise<void> {
  // Defaults per upstream (CLI/cmux.swift:4974-4976).
  const { value: title, rest: rest0 } = parseOption(args, "--title");
  const { value: subtitle, rest: rest1 } = parseOption(rest0, "--subtitle");
  const { value: body, rest: rest2 } = parseOption(rest1, "--body");
  const { value: workspaceArg, rest: rest3 } = parseOption(rest2, "--workspace");
  const { value: surfaceArg } = parseOption(rest3, "--surface");

  const params: JsonObject = {
    title: title ?? "Notification",
    subtitle: subtitle ?? "",
    body: body ?? "",
  };
  if (context.window !== undefined) params["window_id"] = context.window;
  const workspaceRaw = workspaceArg ?? context.io.env["CMUX_WORKSPACE_ID"];
  const workspaceId =
    workspaceRaw !== undefined
      ? await normalizeWorkspaceHandle(workspaceRaw, context.client, context.window)
      : undefined;
  if (workspaceId !== undefined) params["workspace_id"] = workspaceId;
  const surfaceRaw = surfaceArg ?? context.io.env["CMUX_SURFACE_ID"];
  const surfaceId =
    surfaceRaw !== undefined
      ? await normalizeSurfaceHandle(surfaceRaw, context.client, workspaceId)
      : undefined;
  if (surfaceId !== undefined) params["surface_id"] = surfaceId;

  // notification.create — server handling lands in M3; the CLI sends it
  // regardless (an M3-less server answers method_not_found, which surfaces
  // as a normal error).
  const payload = await context.client.request("notification.create", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  context.io.stdout("OK");
}

/**
 * `cmux-win wsl <list-distros | install-cli>` (M4). Both round-trip through the
 * app socket: the main process runs the real `wsl.exe` enumeration / install.
 */
async function runWsl(args: string[], context: CommandContext): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "list-distros") {
    await runWslListDistros(rest, context);
    return;
  }
  if (sub === "install-cli") {
    await runWslInstallCli(rest, context);
    return;
  }
  throw new CLIError(
    `Usage: cmux-win wsl <list-distros|install-cli>. Run 'cmux-win wsl --help' for details.`,
  );
}

async function runWslListDistros(_args: string[], context: CommandContext): Promise<void> {
  const payload = await context.client.request("wsl.list");
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  const distros = Array.isArray(payload["distros"]) ? (payload["distros"] as JsonObject[]) : [];
  if (distros.length === 0) {
    context.io.stdout("No WSL distros");
    return;
  }
  for (const distro of distros) {
    const name = typeof distro["name"] === "string" ? (distro["name"] as string) : "";
    const state = typeof distro["state"] === "string" ? (distro["state"] as string) : "";
    const version = typeof distro["version"] === "number" ? (distro["version"] as number) : "";
    const isDefault = distro["default"] === true;
    const prefix = isDefault ? "* " : "  ";
    const defTag = isDefault ? "  [default]" : "";
    context.io.stdout(`${prefix}${name}  ${state}  v${version}${defTag}`);
  }
}

async function runWslInstallCli(args: string[], context: CommandContext): Promise<void> {
  const { value: distro, rest } = parseOption(args, "--distro");
  const { present: dryRun } = parseFlag(rest, "--dry-run");
  if (distro === undefined) {
    throw new CLIError("install-cli requires --distro <name>");
  }
  const params: JsonObject = { distro };
  if (dryRun) params["dry_run"] = true;
  const payload = await context.client.request("wsl.install-cli", params);
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  if (payload["dry_run"] === true) {
    const commands = Array.isArray(payload["commands"]) ? (payload["commands"] as unknown[]) : [];
    context.io.stdout(`Install plan for '${distro}' (dry run):`);
    for (const command of commands) {
      if (typeof command === "string") context.io.stdout(`  ${command}`);
    }
    return;
  }
  const output = typeof payload["output"] === "string" ? (payload["output"] as string) : "";
  context.io.stdout(output.trim().length > 0 ? output.trim() : "OK");
}

/**
 * `cmux-win hooks <setup|uninstall|status>` (M5). Round-trips through the app
 * socket: the main process runs the pure planner/applier from @cmux-win/agents.
 * The CLI forwards its own HOME so the install lands in the caller's world (a
 * WSL distro's $HOME, or a sandboxed HOME in the e2e).
 */
async function runHooks(args: string[], context: CommandContext): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "setup") return runHooksSetup(rest, context);
  if (sub === "uninstall") return runHooksUninstall(rest, context);
  if (sub === "status") return runHooksStatus(rest, context);
  throw new CLIError(
    "Usage: cmux-win hooks <setup|uninstall|status> [--agent claude|codex|pi|all] [--dry-run] [--json]",
  );
}

/** Caller-world context (home + platform) the app uses to resolve config paths. */
function hooksContextParams(context: CommandContext): JsonObject {
  const env = context.io.env;
  const platform = (context.io.platform ?? process.platform) === "win32" ? "win" : "posix";
  const home =
    env["CWINMUX_AGENT_HOME"] ??
    (platform === "win" ? env["USERPROFILE"] : env["HOME"]);
  const params: JsonObject = { platform };
  if (home !== undefined && home.trim().length > 0) params["home"] = home;
  return params;
}

async function runHooksSetup(args: string[], context: CommandContext): Promise<void> {
  const { value: agent, rest } = parseOption(args, "--agent");
  const { present: dryRun } = parseFlag(rest, "--dry-run");
  const params: JsonObject = { ...hooksContextParams(context) };
  if (agent !== undefined) params["agent"] = agent;
  if (dryRun) params["dry_run"] = true;
  const payload = await context.client.request("agent.hooks.setup", params);
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  const results = Array.isArray(payload["results"]) ? (payload["results"] as JsonObject[]) : [];
  if (results.length === 0) {
    context.io.stdout("No hook-capable agents found (name one with --agent, or install its CLI).");
    return;
  }
  const bridge = typeof payload["bridge_path"] === "string" ? (payload["bridge_path"] as string) : "";
  context.io.stdout(
    payload["dry_run"] === true ? `Hook install plan (dry run):` : `Installed agent hooks:`,
  );
  for (const r of results) {
    const name = typeof r["display_name"] === "string" ? r["display_name"] : String(r["agent"]);
    context.io.stdout(`  ${name}: ${String(r["status"])}`);
    const files = Array.isArray(r["files"]) ? (r["files"] as JsonObject[]) : [];
    for (const f of files) {
      const status = f["status"] !== undefined ? ` [${String(f["status"])}]` : "";
      context.io.stdout(`    ${String(f["path"])}${status}`);
    }
  }
  if (bridge) context.io.stdout(`  bridge: ${bridge}`);
}

async function runHooksUninstall(args: string[], context: CommandContext): Promise<void> {
  const { value: agent } = parseOption(args, "--agent");
  const params: JsonObject = { ...hooksContextParams(context) };
  if (agent !== undefined) params["agent"] = agent;
  const payload = await context.client.request("agent.hooks.uninstall", params);
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  const results = Array.isArray(payload["results"]) ? (payload["results"] as JsonObject[]) : [];
  context.io.stdout("Removed agent hooks:");
  for (const r of results) {
    const name = typeof r["display_name"] === "string" ? r["display_name"] : String(r["agent"]);
    context.io.stdout(`  ${name}: ${String(r["status"])}`);
  }
}

async function runHooksStatus(args: string[], context: CommandContext): Promise<void> {
  const { value: agent } = parseOption(args, "--agent");
  const params: JsonObject = { ...hooksContextParams(context) };
  if (agent !== undefined) params["agent"] = agent;
  const payload = await context.client.request("agent.hooks.status", params);
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  const results = Array.isArray(payload["results"]) ? (payload["results"] as JsonObject[]) : [];
  const bridgeExists = payload["bridge_exists"] === true;
  for (const r of results) {
    const name = typeof r["display_name"] === "string" ? r["display_name"] : String(r["agent"]);
    const installed = r["installed"] === true ? "installed" : "not installed";
    const onPath = r["on_path"] === true ? "" : " (not on PATH)";
    context.io.stdout(`  ${name}: ${installed}${onPath}`);
  }
  context.io.stdout(`  bridge: ${bridgeExists ? "present" : "absent"}`);
}

/**
 * `cmux-win claude-teams [claude-args…]` (M8) — launch Claude Code teammate mode
 * where each teammate lands in a native split of the current workspace.
 *
 * Divergence from cmux (which execs claude in the caller surface + relies on
 * the tmux-compat translation layer): cmux-win asks the app to spawn the LEAD
 * `claude <args>` as a managed pane via `team.launch`; the lead spawns
 * teammates with `cmux-win team spawn` (see runTeam), which the app turns into
 * splits. The behavior — teammates as splits with per-pane agent status —
 * matches cmux.
 */
async function runClaudeTeams(args: string[], context: CommandContext): Promise<void> {
  const { value: workspaceArg, rest } = parseOption(args, "--workspace");
  // Everything else (after an optional `--`) is forwarded to claude verbatim.
  const claudeArgs = (rest[0] === "--" ? rest.slice(1) : rest).filter((t) => t !== "--");

  const params: JsonObject = { agent: "claude", command_args: claudeArgs };
  const workspaceRaw = workspaceArg ?? context.window ?? context.io.env["CMUX_WORKSPACE_ID"];
  if (workspaceRaw !== undefined) {
    const workspaceId = await normalizeWorkspaceHandle(workspaceRaw, context.client, context.window);
    if (workspaceId !== undefined) params["workspace_id"] = workspaceId;
    else params["workspace_id"] = workspaceRaw;
  }

  const payload = await context.client.request("team.launch", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  const team = typeof payload["team_id"] === "string" ? (payload["team_id"] as string) : "team";
  const lead = payload["lead_surface_ref"] ?? payload["lead_surface_id"];
  context.io.stdout(`Started ${team}; Claude lead in ${String(lead)}`);
}

/**
 * `cmux-win delegate --brief <file> | --task <text> [--agent claude|codex] [--account auto|<name>] [--down] [--cwd <dir>]`
 * — hand part of a job to another Claude (or Codex) in a new split of the caller's
 * project. The app picks the account (auto: weekly reset soonest with room),
 * starts the AI there with the brief and accepts Claude's folder-trust prompt.
 */
async function runDelegate(args: string[], context: CommandContext): Promise<void> {
  const { value: brief, rest: r0 } = parseOption(args, "--brief");
  const { value: task, rest: r1 } = parseOption(r0, "--task");
  const { value: account, rest: r2 } = parseOption(r1, "--account");
  const { value: cwd, rest: r3 } = parseOption(r2, "--cwd");
  const { value: agent, rest: r4 } = parseOption(r3, "--agent");
  if (brief === undefined && task === undefined) throw new CLIError(USAGE["delegate"] ?? "delegate requires --brief or --task");
  const params: JsonObject = { account: account ?? "auto" };
  if (agent !== undefined) params["agent"] = agent;
  if (brief !== undefined) params["brief"] = brief;
  if (task !== undefined) params["task"] = task;
  if (cwd !== undefined) params["cwd"] = cwd;
  if (r4.includes("--down")) params["down"] = true;
  const surface = context.io.env["CMUX_SURFACE_ID"];
  const workspace = context.io.env["CMUX_WORKSPACE_ID"];
  if (surface !== undefined) params["surface_id"] = surface;
  if (workspace !== undefined) params["workspace_id"] = workspace;
  const payload = await context.client.request("agent.delegate", params);
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  context.io.stdout(`Started ${String(payload["account"])} in ${String(payload["surface_id"])} (${String(payload["reason"])})`);
}

/** `cmux-win close-surface --surface <id>` — close a pane (e.g. a finished delegate helper). */
async function runCloseSurface(args: string[], context: CommandContext): Promise<void> {
  const { value: surface } = parseOption(args, "--surface");
  if (surface === undefined) throw new CLIError("Usage: cmux-win close-surface --surface <id|ref>");
  const surfaceId = (await normalizeSurfaceHandle(surface, context.client, undefined)) ?? surface;
  const payload = await context.client.request("surface.close", { surface_id: surfaceId });
  context.io.stdout(context.json ? jsonString(payload) : "OK");
}

/** `cmux-win switch-account --surface <id> --account <name>` — move a pane's Claude chat to another account, history kept. */
async function runSwitchAccount(args: string[], context: CommandContext): Promise<void> {
  const { value: surface, rest } = parseOption(args, "--surface");
  const { value: account } = parseOption(rest, "--account");
  if (surface === undefined || account === undefined) throw new CLIError(USAGE["switch-account"] ?? "Usage: cmux-win switch-account --surface <id|ref> --account <name>");
  const surfaceId = (await normalizeSurfaceHandle(surface, context.client, undefined)) ?? surface;
  const payload = await context.client.request("agent.switch_account", { surface_id: surfaceId, account });
  context.io.stdout(context.json ? jsonString(payload) : "OK");
}

/** `cmux-win rename-tab [--surface <id>] <name>` — name a pane (default: the caller's); `--clear` = automatic topic. */
async function runRenameTab(args: string[], context: CommandContext): Promise<void> {
  const { value: surface, rest } = parseOption(args, "--surface");
  const clear = rest.includes("--clear");
  const name = rest.filter((a) => a !== "--clear" && a !== "--").join(" ").trim();
  const target = surface ?? context.io.env["CMUX_SURFACE_ID"];
  if (target === undefined || (!clear && name === "")) throw new CLIError("Usage: cmux-win rename-tab [--surface <id|ref>] <name> | --clear");
  const surfaceId = (await normalizeSurfaceHandle(target, context.client, undefined)) ?? target;
  const payload = await context.client.request("surface.rename", { surface_id: surfaceId, name: clear ? "" : name });
  context.io.stdout(context.json ? jsonString(payload) : "OK");
}

/** `cmux-win pick-account` — which Claude account should take new work, and why. */
async function runPickAccount(_args: string[], context: CommandContext): Promise<void> {
  const payload = await context.client.request("agent.pick_account");
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  context.io.stdout(`${String(payload["account"])}: ${String(payload["reason"])}`);
}

/**
 * `cmux-win team spawn --command <cmd> [--title <t>] [--team <id>]` (M8) — the
 * teammate-spawn contract the Claude team lead invokes. Reads the team id from
 * `--team` or `CWINMUX_TEAM_ID` (injected into the lead's command env).
 */
async function runTeam(args: string[], context: CommandContext): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "list") {
    const payload = await context.client.request("team.list");
    context.io.stdout(jsonString(payload));
    return;
  }
  if (sub !== "spawn") {
    throw new CLIError("Usage: cmux-win team <spawn --command <cmd> [--team <id>] [--title <t>]|list>");
  }
  const { value: command, rest: rest0 } = parseOption(rest, "--command");
  const { value: title, rest: rest1 } = parseOption(rest0, "--title");
  const { value: teamArg } = parseOption(rest1, "--team");
  if (command === undefined || command.trim().length === 0) {
    throw new CLIError("team spawn requires --command <cmd>");
  }
  const teamId =
    teamArg ?? context.io.env["CWINMUX_TEAM_ID"] ?? context.io.env["CMUX_TEAM_ID"];
  const params: JsonObject = { command };
  if (teamId !== undefined) params["team_id"] = teamId;
  if (title !== undefined) params["title"] = title;
  const payload = await context.client.request("team.spawn", params);
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  context.io.stdout(textHandle(payload, context.idFormat, "surface"));
}

/**
 * `cmux-win browser <open|navigate|back|forward|reload|get-url|focus>` (M6) —
 * the browser.* control-method subset (docs/agent-browser-port-spec.md naming).
 * `open` creates a browser pane; the rest target a surface (`--surface`) or the
 * sole live browser pane when unambiguous.
 */
async function runBrowser(args: string[], context: CommandContext): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  const { value: surface, rest: rest1 } = parseOption(rest, "--surface");
  const positional = rest1.filter((t) => t !== "--");

  const surfaceParam: JsonObject = {};
  if (surface !== undefined) surfaceParam["surface_id"] = surface;

  switch (sub) {
    case "open":
    case "goto":
    case "navigate": {
      const url = positional[0];
      if (url === undefined) throw new CLIError(`browser ${sub} requires <url>`);
      const method = sub === "open" ? "browser.open" : "browser.navigate";
      const params: JsonObject = { url, ...surfaceParam };
      const { value: target } = parseOption(rest1, "--workspace");
      if (target !== undefined) params["workspace_id"] = target;
      const { present: newWs } = parseFlag(rest1, "--new-workspace");
      if (newWs) params["new_workspace"] = true;
      const payload = await context.client.request(method, params);
      if (context.json) {
        context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
        return;
      }
      const handle = typeof payload["surface_ref"] === "string" ? payload["surface_ref"] : payload["surface_id"];
      const url2 = typeof payload["url"] === "string" ? payload["url"] : url;
      context.io.stdout(`${String(handle)}  ${url2}`);
      return;
    }
    case "back":
    case "forward":
    case "reload":
    case "focus": {
      const payload = await context.client.request(`browser.${sub}`, surfaceParam);
      if (context.json) {
        context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
        return;
      }
      context.io.stdout("OK");
      return;
    }
    case "get-url":
    case "url": {
      const payload = await context.client.request("browser.get-url", surfaceParam);
      if (context.json) {
        context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
        return;
      }
      context.io.stdout(typeof payload["url"] === "string" ? (payload["url"] as string) : "");
      return;
    }
    default:
      throw new CLIError(
        "Usage: cmux-win browser <open|navigate|back|forward|reload|get-url|focus> [--surface <id>] [<url>]",
      );
  }
}

/** `cmux-win markdown <file>` (M6) — open a live-reloading markdown viewer pane. */
async function runMarkdown(args: string[], context: CommandContext): Promise<void> {
  const positional = args.filter((t) => t !== "--" && !t.startsWith("--"));
  const file = positional[0];
  if (file === undefined) throw new CLIError("markdown requires <file>");
  const abs = resolvePath(process.cwd(), file);
  const payload = await context.client.request("markdown.open", { path: abs });
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  context.io.stdout(textHandle(payload, context.idFormat, "surface"));
}

/**
 * `cmux-win config <get|set|remove|reload|path> [<path>] [<value>]` (M7).
 *
 * cmux-win extends upstream's `config get/set` (macOS scopes it to two ghostty
 * font keys) to a generic cmux.json path get/set that round-trips through the
 * app's ConfigService (the comment-preserving JSONC editor + live reload).
 */
async function runConfig(args: string[], context: CommandContext): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case "get": {
      const path = rest.find((t) => !t.startsWith("--"));
      const params: JsonObject = {};
      if (path !== undefined) params["path"] = path;
      const payload = await context.client.request("config.get", params);
      if (context.json) {
        context.io.stdout(jsonString(payload));
        return;
      }
      if (path === undefined) {
        context.io.stdout(jsonString(payload["config"] ?? {}));
        return;
      }
      const value = payload["value"];
      context.io.stdout(typeof value === "string" ? value : jsonString(value ?? null));
      return;
    }
    case "set": {
      const positional = rest.filter((t) => !t.startsWith("--"));
      const path = positional[0];
      const rawValue = positional.slice(1).join(" ");
      if (path === undefined || rawValue.length === 0) {
        throw new CLIError("Usage: cmux-win config set <path> <value>");
      }
      const payload = await context.client.request("config.set", {
        path,
        value: coerceConfigValue(rawValue),
      });
      if (context.json) {
        context.io.stdout(jsonString(payload));
        return;
      }
      context.io.stdout("OK");
      return;
    }
    case "remove":
    case "unset": {
      const path = rest.find((t) => !t.startsWith("--"));
      if (path === undefined) throw new CLIError("Usage: cmux-win config remove <path>");
      await context.client.request("config.remove", { path });
      context.io.stdout("OK");
      return;
    }
    case "reload": {
      const payload = await context.client.request("config.reload");
      if (context.json) {
        context.io.stdout(jsonString(payload));
        return;
      }
      context.io.stdout("OK");
      return;
    }
    case "path":
    case "paths": {
      const payload = await context.client.request("config.get");
      const p = typeof payload["config_path"] === "string" ? (payload["config_path"] as string) : "";
      context.io.stdout(context.json ? jsonString({ config_path: p }) : p);
      return;
    }
    default:
      throw new CLIError(
        "Usage: cmux-win config <get <path> | set <path> <value> | remove <path> | reload | path>",
      );
  }
}

/** Coerce a CLI string value to JSON when it parses, else keep it as a string. */
function coerceConfigValue(raw: string): JsonValue {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("[") || trimmed.startsWith("{") || trimmed.startsWith('"')) {
    try {
      return JSON.parse(trimmed) as JsonValue;
    } catch {
      /* fall through to string */
    }
  }
  return raw;
}

/** `cmux-win reload-config` — compatibility alias for `config reload`. */
async function runReloadConfig(_args: string[], context: CommandContext): Promise<void> {
  await context.client.request("config.reload");
  context.io.stdout("OK");
}

/** `cmux-win settings [open] [<section>]` (M7) — open/focus the Settings window. */
async function runSettings(args: string[], context: CommandContext): Promise<void> {
  const tokens = args.filter((t) => !t.startsWith("--"));
  let section = tokens[0];
  if (section === "open") section = tokens[1];
  const params: JsonObject = {};
  if (section !== undefined) params["section"] = section;
  await context.client.request("settings.open", params);
  context.io.stdout("OK");
}

/**
 * `cmux-win events [--json]` (M7) — stream the reconnectable cmux event bus as
 * newline-delimited JSON until Ctrl+C, per docs/events.md. Filters: `--after`,
 * `--category` (repeatable), `--name` (repeatable). `--limit <n>` exits after n
 * event frames; `--no-ack` / `--no-heartbeat` hide those frames.
 */
async function runEvents(args: string[], context: CommandContext): Promise<void> {
  if (context.client.streamEvents === undefined) {
    throw new CLIError("events streaming is unavailable on this client");
  }
  const { value: after, rest: r0 } = parseOption(args, "--after");
  const { value: afterSeq, rest: r1 } = parseOption(r0, "--after-seq");
  const { values: categories, rest: r2 } = parseRepeatedOption(r1, "--category");
  const { values: names, rest: r3 } = parseRepeatedOption(r2, "--name");
  const { value: limitRaw, rest: r4 } = parseOption(r3, "--limit");
  const { present: noAck } = parseFlag(r4, "--no-ack");
  const { present: noHeartbeat } = parseFlag(r4, "--no-heartbeat");

  const params: JsonObject = {};
  const afterVal = after ?? afterSeq;
  if (afterVal !== undefined && /^\d+$/.test(afterVal)) params["after_seq"] = Number(afterVal);
  if (categories.length > 0) params["categories"] = categories;
  if (names.length > 0) params["names"] = names;
  if (noHeartbeat) params["include_heartbeats"] = false;
  const limit = limitRaw !== undefined && /^\d+$/.test(limitRaw) ? Number(limitRaw) : undefined;

  let eventCount = 0;
  let stream: { stop(): void; readonly done: Promise<void> } | undefined;
  stream = context.client.streamEvents(params, (frame) => {
    const type = frame["type"];
    if (type === "ack" && noAck) return;
    if (type === "heartbeat" && noHeartbeat) return;
    context.io.stdout(jsonString(frame));
    if (type === "event") {
      eventCount += 1;
      if (limit !== undefined && eventCount >= limit) stream?.stop();
    }
  });
  await stream.done;
}

/**
 * `cmux-win top [--json]` (M9) — per-surface process snapshot (cmux `cmux top`).
 * `--json` prints the raw `system.top` payload; text prints a workspace →
 * surface → totals summary.
 */
async function runTop(_args: string[], context: CommandContext): Promise<void> {
  const payload = await context.client.request("system.top");
  if (context.json) {
    context.io.stdout(jsonString(payload));
    return;
  }
  const workspaces = Array.isArray(payload["workspaces"]) ? (payload["workspaces"] as JsonObject[]) : [];
  if (workspaces.length === 0) {
    context.io.stdout("No processes");
    return;
  }
  const fmtMem = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)}M`;
  for (const ws of workspaces) {
    const title = typeof ws["title"] === "string" ? (ws["title"] as string) : String(ws["workspaceId"]);
    context.io.stdout(`${title}`);
    const surfaces = Array.isArray(ws["surfaces"]) ? (ws["surfaces"] as JsonObject[]) : [];
    for (const s of surfaces) {
      const handle = typeof s["surfaceId"] === "string" ? (s["surfaceId"] as string) : "";
      const shell = typeof s["shell"] === "string" ? (s["shell"] as string) : "";
      const rootPid = s["rootPid"] === null || s["rootPid"] === undefined ? "-" : String(s["rootPid"]);
      const cpu = typeof s["cpuPercent"] === "number" ? (s["cpuPercent"] as number) : 0;
      const mem = typeof s["memoryBytes"] === "number" ? (s["memoryBytes"] as number) : 0;
      const count = typeof s["processCount"] === "number" ? (s["processCount"] as number) : 0;
      context.io.stdout(
        `  ${handle}  ${shell}  pid=${rootPid}  cpu=${cpu.toFixed(1)}%  mem=${fmtMem(mem)}  procs=${count}`,
      );
    }
  }
  const totals = (payload["totals"] as JsonObject) ?? {};
  const tCpu = typeof totals["cpuPercent"] === "number" ? (totals["cpuPercent"] as number) : 0;
  const tMem = typeof totals["memoryBytes"] === "number" ? (totals["memoryBytes"] as number) : 0;
  const tCount = typeof totals["processCount"] === "number" ? (totals["processCount"] as number) : 0;
  context.io.stdout(`total  cpu=${tCpu.toFixed(1)}%  mem=${fmtMem(tMem)}  procs=${tCount}`);
}

/**
 * `cmux-win layout <save|open|list|get|delete>` (M9) — saved workspace layouts
 * (cmux SavedLayoutStore). save/open create/apply named workspace shapes.
 */
async function runLayout(args: string[], context: CommandContext): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case "save": {
      const { value: nameOpt, rest: r0 } = parseOption(rest, "--name");
      const { value: description, rest: r1 } = parseOption(r0, "--description");
      const { present: overwrite, rest: r2 } = parseFlag(r1, "--overwrite");
      const { value: workspace } = parseOption(r2, "--workspace");
      const name = nameOpt ?? r2.find((t) => !t.startsWith("--"));
      if (name === undefined) throw new CLIError("Usage: cmux-win layout save <name> [--overwrite]");
      const params: JsonObject = { name, overwrite };
      if (description !== undefined) params["description"] = description;
      if (workspace !== undefined) params["workspace_id"] = workspace;
      const payload = await context.client.request("layout.save", params);
      context.io.stdout(context.json ? jsonString(payload) : `OK layout=${name}`);
      return;
    }
    case "open": {
      const name = rest.find((t) => !t.startsWith("--"));
      if (name === undefined) throw new CLIError("Usage: cmux-win layout open <name>");
      const payload = await context.client.request("layout.open", { name });
      if (context.json) {
        context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
        return;
      }
      context.io.stdout(textHandle(payload, context.idFormat, "workspace"));
      return;
    }
    case "list": {
      const payload = await context.client.request("layout.list");
      if (context.json) {
        context.io.stdout(jsonString(payload));
        return;
      }
      const layouts = Array.isArray(payload["layouts"]) ? (payload["layouts"] as JsonObject[]) : [];
      if (layouts.length === 0) {
        context.io.stdout("No saved layouts");
        return;
      }
      for (const l of layouts) {
        const name = typeof l["name"] === "string" ? (l["name"] as string) : "";
        const panes = typeof l["paneCount"] === "number" ? (l["paneCount"] as number) : 0;
        const desc = typeof l["description"] === "string" ? (l["description"] as string) : "";
        context.io.stdout(`  ${name}\t${panes} panes${desc ? `\t${desc}` : ""}`);
      }
      return;
    }
    case "get": {
      const name = rest.find((t) => !t.startsWith("--"));
      if (name === undefined) throw new CLIError("Usage: cmux-win layout get <name>");
      const payload = await context.client.request("layout.get", { name });
      context.io.stdout(jsonString(payload));
      return;
    }
    case "delete": {
      const name = rest.find((t) => !t.startsWith("--"));
      if (name === undefined) throw new CLIError("Usage: cmux-win layout delete <name>");
      await context.client.request("layout.delete", { name });
      context.io.stdout("OK");
      return;
    }
    default:
      throw new CLIError("Usage: cmux-win layout <save <name> | open <name> | list | get <name> | delete <name>>");
  }
}

/** `cmux-win diff [--cwd <dir>]` (M6) — open a diff viewer pane for a repo's `git diff`. */
async function runDiff(args: string[], context: CommandContext): Promise<void> {
  const { value: cwd } = parseOption(args, "--cwd");
  const abs = resolvePath(process.cwd(), cwd ?? ".");
  const payload = await context.client.request("diff.open", { cwd: abs });
  if (context.json) {
    context.io.stdout(jsonString(formatIDs(payload, context.idFormat)));
    return;
  }
  context.io.stdout(textHandle(payload, context.idFormat, "surface"));
}
