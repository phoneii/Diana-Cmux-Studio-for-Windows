// Real-window check for sidebar project drag-to-reorder (isolated profile).
// Usage: node e2e/project-reorder.e2e.mjs <out-dir>   (after `npm run build`)
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(fileURLToPath(import.meta.url), "..", "..");
const outDir = process.argv[2] ?? tmpdir();
const scratch = mkdtempSync(join(tmpdir(), "cmux-reorder-"));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` - ${detail}` : ""}`);
};

const env = { ...process.env, CWINMUX_SOCKET_PATH: "\\\\.\\pipe\\cwinmux-reorder-e2e", CWINMUX_RELAY_DIR: join(scratch, "relay"), CWINMUX_CONFIG_PATH: join(scratch, "config.json"), CWINMUX_THEME: "dark" };
for (const key of Object.keys(env)) if (/^CMUX_/.test(key) || key === "ELECTRON_RUN_AS_NODE") delete env[key];

const app = await electron.launch({
  executablePath: join(desktopDir, "..", "..", "node_modules", "electron", "dist", "electron.exe"),
  args: [".", `--user-data-dir=${join(scratch, "userData")}`],
  cwd: desktopDir,
  env,
  timeout: 45_000,
});
try {
  const page = await app.firstWindow({ timeout: 30_000 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.waitForFunction(() => Boolean(window.cwinmuxTest), { timeout: 30_000 });
  await page.setViewportSize?.({ width: 1100, height: 700 });
  for (const dir of ["C:\\Windows", "C:\\Users", "C:\\ProgramData"]) await page.evaluate((cwd) => window.cwinmuxTest.newWorkspaceAt(cwd), dir);
  await page.waitForFunction(() => document.querySelectorAll("[data-project-index]").length >= 4, { timeout: 15_000 });
  // Several projects can share a title, so order is compared by workspace id.
  const titles = () => page.$$eval("[data-project-index] .sidebar-row", (els) => els.map((e) => e.getAttribute("data-workspace-id")));
  const before = await titles();
  console.log("before:", before.join(" | "));
  await page.screenshot({ path: join(outDir, "reorder-1-before.png") });

  // Drag the last project to the top with real mouse events.
  const rows = await page.$$("[data-project-index] .project-select");
  const src = await rows[rows.length - 1].boundingBox();
  const dst = await rows[0].boundingBox();
  await page.mouse.move(src.x + 60, src.y + src.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(src.x + 60, src.y + src.height / 2 + ((dst.y - src.y - 6) * i) / 12);
  await page.waitForTimeout(250);
  const mid = await page.evaluate(() => ({
    dragging: document.querySelectorAll(".diana-project.dragging").length,
    shifted: [...document.querySelectorAll("[data-project-index]")].filter((e) => e.style.transform && e.style.transform !== "translateY(0px)").length,
  }));
  await page.screenshot({ path: join(outDir, "reorder-2-dragging.png") });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const after = await titles();
  console.log("after:", after.join(" | "));
  await page.screenshot({ path: join(outDir, "reorder-3-after.png") });
  check("drag lifts the row and slides the others (preview)", mid.dragging === 1 && mid.shifted >= 2, JSON.stringify(mid));
  check("drop moves the last project to the top", after[0] === before[before.length - 1] && after.length === before.length, after[0] ?? "");
  const order = await page.evaluate(() => window.cwinmuxTest.layout().workspaces.map((w) => w.id));
  check("store order matches the sidebar", JSON.stringify(order) === JSON.stringify(after), order.join(","));
  const styles = await page.$$eval("[data-project-index]", (els) => els.map((e) => e.style.transform || ""));
  check("no leftover transforms after drop", styles.every((t) => t === "" ), styles.join(","));

  // A plain click still selects (not swallowed after a drag).
  await (await page.$$("[data-project-index] .project-select"))[2].click();
  await page.waitForTimeout(200);
  const activeIdx = await page.$$eval("[data-project-index]", (els) => els.findIndex((e) => e.classList.contains("active")));
  check("click after drag still selects", activeIdx === 2, String(activeIdx));

  // Keyboard: Alt+Up moves the focused project up one.
  const t2 = (await titles())[2];
  await (await page.$$("[data-project-index] .project-select"))[2].focus();
  await page.keyboard.press("Alt+ArrowUp");
  await page.waitForTimeout(200);
  check("Alt+ArrowUp moves the project up one", (await titles())[1] === t2);

  // Esc cancels a drag.
  const beforeEsc = await titles();
  const r0 = await (await page.$$("[data-project-index] .project-select"))[0].boundingBox();
  await page.mouse.move(r0.x + 60, r0.y + r0.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(r0.x + 60, r0.y + r0.height / 2 + i * 12);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(300);
  check("Esc cancels the drag", JSON.stringify(await titles()) === JSON.stringify(beforeEsc));
  check("no renderer errors", errors.length === 0, errors.join("; "));
} finally {
  await app.close().catch(() => {});
  rmSync(scratch, { recursive: true, force: true });
}
writeFileSync(join(outDir, "reorder-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
