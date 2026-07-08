/**
 * TeamService — cmux-win's `claude-teams` equivalent (M8).
 *
 * cmux's `claude-teams` launches Claude Code with its tmux integration and a
 * large tmux-compat translation layer (CLI/CMUXCLI+TmuxCompatSupport.swift,
 * thousands of lines, macOS/AppKit-specific): Claude's teammate mode issues
 * tmux `split-window` commands that cmux intercepts and turns into native
 * splits, so each teammate lands in a pane of the current workspace.
 *
 * cmux-win does NOT reimplement the tmux-compat wire protocol (documented
 * divergence — see the report / WIRING.md). Instead it exposes a native
 * teammate-spawn contract that produces the SAME user-visible behavior:
 *
 *   - `team.launch` (from `cmux-win claude-teams [args]`): allocate a team,
 *     spawn the LEAD `claude <args>` into a fresh split of the target
 *     workspace, and mark that pane as the team lead. The lead runs with
 *     `CWINMUX_TEAMS=1` + `CWINMUX_TEAM_ID` in its command env so it (or a
 *     teammate-mode wrapper) spawns teammates by running `cmux-win team spawn`.
 *   - `team.spawn` (from `cmux-win team spawn --command <cmd>`): split the team's
 *     workspace into a new pane, run the teammate command there, and register
 *     its agent identity so the sidebar shows per-pane agent status.
 *
 * Each teammate (and the lead) is a native split of the current workspace,
 * matching cmux's outcome. Env injection uses a POSIX command prefix
 * (`CWINMUX_TEAM_ID=… <cmd>`); a native-Windows build would inject the same
 * vars at surface spawn instead (noted divergence).
 */
import { ok, err, type ControlServer, type JsonObject } from "@cmux-win/control-protocol";
import type { SessionHost } from "../../../../../packages/pty/src/session-host";
import type { RendererBridge } from "../control/renderer-bridge";
import type { AgentService } from "./agent-service";

const SPAWN_WAIT_MS = 5_000;
const SPAWN_POLL_MS = 100;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Team {
  readonly id: string;
  readonly agentId: string;
  workspaceId: string;
  leadSurfaceId: string | null;
  memberSurfaceIds: string[];
}

/** Resolve the RendererBridge for the FOCUSED window (multi-window aware). */
export type BridgeResolver = () => RendererBridge | null;

export class TeamService {
  private readonly teams = new Map<string, Team>();
  private seq = 0;

  constructor(
    private readonly resolveBridge: BridgeResolver,
    private readonly host: SessionHost,
    private readonly agents: AgentService | null,
  ) {}

  registerSocketMethods(server: ControlServer): void {
    server.register("team.launch", (params) => this.launch(params));
    server.register("team.spawn", (params) => this.spawn(params));
    server.register("team.list", () => this.list());
  }

  private list() {
    return ok({
      teams: [...this.teams.values()].map((t) => ({
        team_id: t.id,
        agent: t.agentId,
        workspace_id: t.workspaceId,
        lead_surface_id: t.leadSurfaceId,
        member_surface_ids: t.memberSurfaceIds,
      })),
    });
  }

  private str(params: JsonObject, key: string): string | undefined {
    const v = params[key];
    if (typeof v !== "string") return undefined;
    const t = v.trim();
    return t.length > 0 ? t : undefined;
  }

  /** `claude-teams` → allocate a team + spawn the lead agent in a fresh split. */
  private async launch(params: JsonObject) {
    const bridge = this.resolveBridge();
    if (bridge === null) return err("unavailable", "No focused window");
    const agentId = this.str(params, "agent") ?? "claude";
    const argsRaw = params["command_args"];
    const args = Array.isArray(argsRaw) ? argsRaw.filter((a): a is string => typeof a === "string") : [];

    // Resolve the target workspace (explicit, else the selected one).
    const snapshot = await bridge.snapshot();
    const wsParam = this.str(params, "workspace_id");
    const workspace =
      (wsParam !== undefined ? snapshot.workspaces.find((w) => w.id === wsParam) : undefined) ??
      snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId) ??
      snapshot.workspaces[0];
    if (workspace === undefined) return err("not_found", "No workspace to launch a team in");

    const teamId = `team:${(this.seq += 1)}`;
    const team: Team = {
      id: teamId,
      agentId,
      workspaceId: workspace.id,
      leadSurfaceId: null,
      memberSurfaceIds: [],
    };
    this.teams.set(teamId, team);

    const leadCmd = [this.binary(agentId), ...args].join(" ");
    const surfaceId = await this.spawnIntoSplit(bridge, workspace.id, leadCmd, teamId, true);
    if (surfaceId === null) {
      this.teams.delete(teamId);
      return err("internal_error", "Failed to create the team lead pane");
    }
    team.leadSurfaceId = surfaceId;
    team.memberSurfaceIds.push(surfaceId);
    this.agents?.noteTeammate(surfaceId, workspace.id, agentId);

    return ok({
      team_id: teamId,
      agent: agentId,
      workspace_id: workspace.id,
      workspace_ref: workspace.id,
      lead_surface_id: surfaceId,
      lead_surface_ref: surfaceId,
    });
  }

  /** `team spawn` → split the team's workspace and run the teammate command. */
  private async spawn(params: JsonObject) {
    const bridge = this.resolveBridge();
    if (bridge === null) return err("unavailable", "No focused window");
    const teamId = this.str(params, "team_id");
    const command = this.str(params, "command");
    if (command === undefined) return err("invalid_params", "Missing command");

    const team = teamId !== undefined ? this.teams.get(teamId) : this.mostRecentTeam();
    if (team === undefined) return err("not_found", "No such team", { team_id: teamId ?? null });

    const surfaceId = await this.spawnIntoSplit(bridge, team.workspaceId, command, team.id, false);
    if (surfaceId === null) return err("internal_error", "Failed to create the teammate pane");
    team.memberSurfaceIds.push(surfaceId);
    // A teammate command usually starts with the agent binary; attribute the
    // pane to the team's agent so the sidebar shows its status immediately.
    this.agents?.noteTeammate(surfaceId, team.workspaceId, team.agentId);

    return ok({
      team_id: team.id,
      workspace_id: team.workspaceId,
      surface_id: surfaceId,
      surface_ref: surfaceId,
    });
  }

  private mostRecentTeam(): Team | undefined {
    let last: Team | undefined;
    for (const t of this.teams.values()) last = t;
    return last;
  }

  /**
   * Split `workspaceId`, wait for the new pane's PTY, then type the command
   * (POSIX env-prefixed so `cmux-win team spawn` from inside knows the team).
   */
  private async spawnIntoSplit(
    bridge: RendererBridge,
    workspaceId: string,
    command: string,
    teamId: string,
    isLead: boolean,
  ): Promise<string | null> {
    const split = (await bridge
      .call("layout.split", { workspaceId })
      .catch(() => null)) as { surfaceId: string } | null;
    if (split === null) return null;
    const surfaceId = split.surfaceId;

    const deadline = Date.now() + SPAWN_WAIT_MS;
    while (!this.host.has(surfaceId)) {
      if (Date.now() > deadline) return surfaceId; // pane exists; PTY lagged
      await sleep(SPAWN_POLL_MS);
    }
    const prefix = `CWINMUX_TEAM_ID=${teamId} ${isLead ? "CWINMUX_TEAMS=1 " : ""}`;
    this.host.write(surfaceId, `${prefix}${command}\n`);
    return surfaceId;
  }

  private binary(agentId: string): string {
    return agentId === "claude" ? "claude" : agentId;
  }
}
