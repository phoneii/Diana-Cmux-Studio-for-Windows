/**
 * The panes a new project opens with (owner 2026-11-29): one pane per account
 * the owner has, no preset Frontend/Backend/Testing roles. The built-in Hermes
 * default is not an account, so it only counts when the owner added a Hermes
 * profile of their own. Panes sit side by side; five or more wrap to two rows.
 */
import type { DianaProfile } from "../shared/diana";

export type ProjectLayoutNode =
  | { type: "leaf"; surface: { kind: "terminal"; cwd: string; diana: { label: string; role: string; provider: DianaProfile["provider"]; profileId: string } } }
  | { type: "split"; orientation: "horizontal" | "vertical"; ratio: number; first: ProjectLayoutNode; second: ProjectLayoutNode };

export function projectAccounts(profiles: readonly DianaProfile[]): DianaProfile[] {
  return profiles.filter((p) => p.provider !== "hermes" || p.configDir !== null);
}

function row(nodes: ProjectLayoutNode[], orientation: "horizontal" | "vertical"): ProjectLayoutNode {
  if (nodes.length === 1) return nodes[0]!;
  return { type: "split", orientation, ratio: 1 / nodes.length, first: nodes[0]!, second: row(nodes.slice(1), orientation) };
}

/** One pane per account, or null when there is none (caller falls back to a plain shell). */
export function projectLayout(profiles: readonly DianaProfile[], cwd: string): ProjectLayoutNode | null {
  const panes: ProjectLayoutNode[] = projectAccounts(profiles).map((p) => ({
    type: "leaf",
    surface: { kind: "terminal", cwd, diana: { label: p.name, role: "", provider: p.provider, profileId: p.id } },
  }));
  if (panes.length === 0) return null;
  if (panes.length <= 4) return row(panes, "horizontal");
  const top = Math.ceil(panes.length / 2);
  return { type: "split", orientation: "vertical", ratio: 0.5, first: row(panes.slice(0, top), "horizontal"), second: row(panes.slice(top), "horizontal") };
}
