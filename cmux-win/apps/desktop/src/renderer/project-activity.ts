/**
 * Sidebar activity, tracked per terminal surface and rolled up per project.
 *
 *   waiting  — an agent needs input        (highest priority, blue)
 *   working  — an agent is running         (spinner)
 *   done     — an agent finished, unseen   (green blink until that pane is viewed)
 *   command  — a shell command is running  (yellow spinner; owner 2026-12-07)
 *
 * The project icon shows its most important surface, and clicking the project
 * jumps to exactly that surface. A surface counts as viewed when it is the
 * focused pane of the active project while the window has focus.
 */
import { useEffect, useRef, useState } from "react";
import type { AgentStatus } from "../shared/ipc";
import { useAgentStore } from "./store/agentStore";
import { useWorkspaceStore } from "./store/workspaceStore";

export type Activity = "waiting" | "working" | "done" | "command";

const PRIORITY: Record<Activity, number> = { waiting: 4, working: 3, done: 2, command: 1 };

/** Pure transition of the unseen-done set; `viewed` is the pane the owner is looking at. */
export function nextDoneSet(
  previous: Record<string, AgentStatus>,
  current: Record<string, AgentStatus>,
  done: ReadonlySet<string>,
  viewed: string | null,
): Set<string> {
  const next = new Set(done);
  for (const [id, status] of Object.entries(current)) {
    if (status === "running" || status === "awaiting-input") next.delete(id);
    else if (previous[id] === "running" && id !== viewed) next.add(id);
  }
  for (const id of next) if (!(id in current)) next.delete(id);
  if (viewed) next.delete(viewed);
  return next;
}

export function activityOf(status: AgentStatus | undefined, done: boolean, command = false): Activity | null {
  if (status === "awaiting-input") return "waiting";
  if (status === "running") return "working";
  if (done) return "done";
  return command ? "command" : null;
}

/** The project's most important surface (ties keep pane order). */
export function topActivity(
  surfaceIds: readonly string[],
  bySurface: Readonly<Record<string, Activity | null>>,
): { activity: Activity; surfaceId: string } | null {
  let best: { activity: Activity; surfaceId: string } | null = null;
  for (const surfaceId of surfaceIds) {
    const activity = bySurface[surfaceId];
    if (activity && (!best || PRIORITY[activity] > PRIORITY[best.activity])) best = { activity, surfaceId };
  }
  return best;
}

/** The unseen-done panes, for pane sleep (control-bridge); kept by <ActivityTracker/>, which never unmounts. */
let doneNow: ReadonlySet<string> = new Set();
export const unseenDone = (surfaceId: string): boolean => doneNow.has(surfaceId);

/** Keeps `unseenDone` current while the sidebar is hidden too. Renders nothing. */
export function ActivityTracker(): null {
  useSurfaceActivity(true);
  return null;
}

function viewedSurface(windowFocused: boolean): string | null {
  if (!windowFocused) return null;
  const s = useWorkspaceStore.getState();
  return s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.focusedSurfaceId ?? null;
}

/** Per-surface activity for the sidebar (state changes happen in effects only). */
export function useSurfaceActivity(track = false): Record<string, Activity | null> {
  const agents = useAgentStore((s) => s.view.surfaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const focused = useWorkspaceStore((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.focusedSurfaceId ?? null);
  const previous = useRef<Record<string, AgentStatus>>({});
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const current: Record<string, AgentStatus> = {};
    for (const [id, agent] of Object.entries(agents)) current[id] = agent.status;
    const prev = previous.current;
    previous.current = current;
    setDone((set) => nextDoneSet(prev, current, set, viewedSurface(document.hasFocus())));
  }, [agents, activeId, focused]);

  useEffect(() => { if (track) doneNow = done; }, [track, done]);

  // Returning to the window counts as viewing the focused pane.
  useEffect(() => {
    const onFocus = (): void => setDone((set) => nextDoneSet(previous.current, previous.current, set, viewedSurface(true)));
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const result: Record<string, Activity | null> = {};
  for (const [id, agent] of Object.entries(agents)) result[id] = activityOf(agent.status, done.has(id), agent.command === true);
  return result;
}
