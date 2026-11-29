import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AccountUsage } from "../src/renderer/AccountsPanel";
import type { DianaProfile, DianaUsage } from "../src/shared/diana";

const profile: DianaProfile = { id: "codex-fixture", name: "Codex Fixture", provider: "codex", configDir: null };
const fiveHour = new Date(2026, 10, 27, 9, 30);
const weekly = new Date(2026, 11, 2, 17, 45);
const usage: DianaUsage = {
  profileId: profile.id,
  status: "available",
  checkedAt: fiveHour.getTime(),
  source: "Fixture CLI",
  message: "",
  windows: [
    { label: "5H", usedPercent: 20, resetsAt: fiveHour.getTime() / 1000 },
    { label: "7D", usedPercent: 35, resetsAt: weekly.getTime() / 1000 },
  ],
};

it("shows the short 5H and weekly reset times before the collapsed details", () => {
  const html = renderToStaticMarkup(<AccountUsage profile={profile} usage={usage} loading={false} />);
  const overview = html.split("<details")[0];
  expect(overview).toMatch(/5H.*20%.*<time[^>]*>27 พ\.ย\. 09:30<\/time>/);
  expect(overview).toMatch(/7D.*35%.*<time[^>]*>2 ธ\.ค\. 17:45<\/time>/);
  expect(overview).toContain(`dateTime="${weekly.toISOString()}"`);
  expect(html).toContain("Fixture CLI");
});

it("does not invent a reset time for a window without one", () => {
  const html = renderToStaticMarkup(<AccountUsage profile={profile} usage={{ ...usage, windows: [
    { label: "5H", usedPercent: 20, resetsAt: null },
  ] }} loading={false} />);
  expect(html).toContain("20%");
  expect(html).not.toContain("<time");
});
