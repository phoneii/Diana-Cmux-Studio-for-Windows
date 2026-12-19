import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { AccountSwitch, switchPaneAccount } from "../src/renderer/AccountSwitch";
import { useDianaStore } from "../src/renderer/diana-state";
import type { DianaProfile } from "../src/shared/diana";

const A: DianaProfile = { id: "a", name: "Claude A", provider: "claude", configDir: "X:\\a" };
const B: DianaProfile = { id: "b", name: "Claude B", provider: "claude", configDir: "X:\\b" };

afterEach(() => {
  vi.unstubAllGlobals();
  useDianaStore.getState().setError(null);
});

it("the pane header lists every Claude account, the current one picked, and is locked while Claude works", () => {
  const profiles: DianaProfile[] = [A, B, { id: "c", name: "Codex", provider: "codex", configDir: null }];
  const idle = renderToStaticMarkup(<AccountSwitch surfaceId="surface:1" account="Claude B" running={false} profiles={profiles} />);
  expect(idle).toContain('<option value="b" selected="">Claude B</option>');
  expect(idle).toContain('<option value="a">Claude A</option>');
  expect(idle).not.toContain("Codex");
  expect(idle).not.toContain("disabled");
  const busy = renderToStaticMarkup(<AccountSwitch surfaceId="surface:1" account="Claude B" running profiles={profiles} />);
  expect(busy).toContain("disabled");
  expect(busy).toContain("รอให้เสร็จก่อน");
});

it("picking an account asks once, then moves the chat; a refusal shows its reason", async () => {
  const switchAccount = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce("Claude กำลังทำงาน");
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal("window", { confirm, cwinmux: { switchAccount } });

  await switchPaneAccount("surface:1", A); // owner said no
  expect(switchAccount).not.toHaveBeenCalled();
  await switchPaneAccount("surface:1", A);
  expect(switchAccount).toHaveBeenCalledWith("surface:1", "a");
  expect(useDianaStore.getState().error).toBeNull();
  await switchPaneAccount("surface:1", A);
  expect(useDianaStore.getState().error).toBe("Claude กำลังทำงาน");
});
