import { describe, expect, it } from "vitest";
import { projectLayout } from "../src/renderer/project-layout";
import type { DianaProfile } from "../src/shared/diana";

const leaves = (n: unknown): string[] => {
  const node = n as { type: string; surface?: { diana: { label: string } }; first?: unknown; second?: unknown };
  return node.type === "leaf" ? [node.surface!.diana.label] : [...leaves(node.first), ...leaves(node.second)];
};
const p = (id: string, name: string, provider: DianaProfile["provider"], configDir: string | null = null): DianaProfile => ({ id, name, provider, configDir });

describe("new project panes (owner 2026-11-29)", () => {
  it("opens one pane per account, with no preset roles; built-in Hermes is not an account", () => {
    const layout = projectLayout([p("claude-default", "Claude A", "claude"), p("claude-b", "Claude B", "claude", "C:/x"), p("codex-default", "Codex A", "codex"), p("hermes-default", "Hermes", "hermes")], "D:/proj");
    expect(leaves(layout)).toEqual(["Claude A", "Claude B", "Codex A"]);
    expect(JSON.stringify(layout)).not.toMatch(/Frontend|Backend|Testing/);
    expect(layout).toMatchObject({ orientation: "horizontal", ratio: 1 / 3, second: { ratio: 1 / 2 } });
  });

  it("wraps to two rows from five accounts, and is empty without accounts", () => {
    const five = projectLayout(Array.from({ length: 5 }, (_, i) => p(`c${i}`, `C${i}`, "claude")), "D:/x");
    expect(five).toMatchObject({ orientation: "vertical" });
    expect(leaves(five)).toHaveLength(5);
    expect(projectLayout([], "D:/x")).toBeNull();
  });
});
