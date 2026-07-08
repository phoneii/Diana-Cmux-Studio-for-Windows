// m1.e2e.mjs — M1 terminal-parity e2e for the cwinmux desktop app.
//
// Runs after smoke.e2e.mjs (same harness: built bundle under Xvfb via
// playwright _electron; see smoke.e2e.mjs for the launch gotchas —
// ELECTRON_RUN_AS_NODE must stay unset, WebGL renderer means the xterm
// buffer is NOT in the DOM so buffer content is asserted via the serialize
// test hook / OSC event log / screenshots).
//
// Asserts (M1 exit criteria):
//   (a) OSC 133 prompt-marks flow: bash shell integration is active — the
//       event log has mark A after the first prompt; running a command adds
//       B/C/D with exitCode 0 (and a failing command reports its real code)
//   (b) OSC 9 notification: printf '\033]9;hello-cwinmux\007' produces a
//       notification event with body "hello-cwinmux"
//   (c) OSC 0 title: printf '\033]0;my-title\007' produces a title event and
//       the titlebar strip text updates to "my-title"
//   (d) theme applied: --cmux-terminal-bg CSS var on documentElement equals
//       the default dark theme background (#1e1e1e, Apple System Colors),
//       body background is themed, and a screenshot shows it
//   (e) find bar: Ctrl+F opens the overlay, typing a query keeps it visible
//       (+ decoration highlight), Escape closes it
//   (+) serialize test hook returns the terminal buffer (WebGL-safe assert)
//
// CWINMUX_THEME=dark pins nativeTheme so the resolved default is
// deterministic under Xvfb (no desktop portal to report a scheme).

import { _electron as electron } from "playwright";
import { mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, "..");
const shotsDir = join(__dirname, "screenshots");
mkdirSync(shotsDir, { recursive: true });

const ELECTRON_TEE = join(__dirname, "electron-tee.sh");
const MAIN_LOG = join(shotsDir, "m1-main-process.log");
const WEBGL_FLAGS = [
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];
const FALLBACK_FLAGS = ["--disable-gpu"];

const DEFAULT_DARK_BG = "#1e1e1e"; // Apple System Colors (cmux stock dark)

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return undefined;
    await sleep(stepMs);
  }
}

async function launch(flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    // M3b: fresh single-workspace start; disable session restore.
    CWINMUX_NO_RESTORE: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
  };
  delete env.ELECTRON_RUN_AS_NODE; // fatal for Electron apps if leaked
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

const readMainLog = () => {
  try {
    return readFileSync(MAIN_LOG, "utf8");
  } catch {
    return "";
  }
};

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m1] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m1] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  // --- boot: real pty host + terminal + spawned pid ------------------------
  const hostLine = await waitFor(
    () => readMainLog().match(/\[cmux-win\] SessionHost: .*/)?.[0],
    15_000
  );
  check(
    "real pty host selected",
    hostLine === "[cmux-win] SessionHost: @cmux-win/pty",
    hostLine ?? "no SessionHost line"
  );

  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  // M2 moved the pid off the titlebar; assert the spawned pid via the hook.
  const pid = await waitFor(async () => {
    const p = await page.evaluate(() => {
      const s = window.cwinmuxTest?.surfaces?.()[0];
      return s ? window.cwinmuxTest.pid(s) : null;
    });
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("terminal mounted and shell spawned", Boolean(pid), pid ? `pid ${pid}` : "no pid");

  // Shell-integration scripts materialized at startup.
  check(
    "shell-integration scripts materialized",
    /\[cmux-win\] shell integration scripts at /.test(readMainLog()),
    "main log line"
  );

  // --- surface id via renderer test hook -----------------------------------
  const surfaceId = await waitFor(
    () => page.evaluate(() => window.cwinmuxTest?.surfaces()[0]),
    10_000
  );
  check("test hook exposes surface id", Boolean(surfaceId), surfaceId ?? "none");
  if (!surfaceId) throw new Error("no surface id — cannot continue");

  const getEvents = () =>
    page.evaluate((id) => window.cwinmux.getOscEvents(id), surfaceId);

  // --- (a) prompt-marks: integration active at first prompt ----------------
  const promptMarkA = await waitFor(async () => {
    const events = await getEvents();
    return events.some((e) => e.kind === "prompt-mark" && e.mark === "A")
      ? true
      : undefined;
  }, 15_000);
  check("(a) prompt-mark A after first prompt (bash integration active)", Boolean(promptMarkA));

  // Run a command; expect C (preexec), D;0 (command end), A, B (new prompt).
  let before = (await getEvents()).length;
  await page.click(".xterm");
  await page.keyboard.type("true", { delay: 15 });
  await page.keyboard.press("Enter");

  const cmdMarks = await waitFor(async () => {
    const evs = (await getEvents()).slice(before);
    const kinds = evs.filter((e) => e.kind === "prompt-mark");
    const hasC = kinds.some((e) => e.mark === "C");
    const hasD0 = kinds.some((e) => e.mark === "D" && e.exitCode === 0);
    const hasB = kinds.some((e) => e.mark === "B");
    return hasC && hasD0 && hasB ? { hasC, hasD0, hasB } : undefined;
  }, 15_000);
  check(
    "(a) command produced B/C/D marks with exitCode 0",
    Boolean(cmdMarks),
    cmdMarks ? "C, D;0, B all seen" : "missing marks"
  );

  // A failing command must report its real exit code.
  before = (await getEvents()).length;
  await page.keyboard.type("sh -c 'exit 3'", { delay: 15 });
  await page.keyboard.press("Enter");
  const dNonZero = await waitFor(async () => {
    const evs = (await getEvents()).slice(before);
    return evs.find((e) => e.kind === "prompt-mark" && e.mark === "D" && e.exitCode === 3);
  }, 15_000);
  check("(a) failing command reports D with exitCode 3", Boolean(dNonZero));

  // --- (b) OSC 9 notification ----------------------------------------------
  await page.keyboard.type("printf '\\033]9;hello-cwinmux\\007'", { delay: 15 });
  await page.keyboard.press("Enter");
  const notif = await waitFor(async () => {
    const evs = await getEvents();
    return evs.find((e) => e.kind === "notification" && e.body === "hello-cwinmux");
  }, 15_000);
  check(
    "(b) OSC 9 notification event with body hello-cwinmux",
    Boolean(notif),
    notif ? `source=${notif.source}` : "no notification event"
  );
  // Main also logs it (M1 contract: emit to renderer + log in main).
  check(
    "(b) notification logged in main process",
    /\[cmux-win\] notification \(osc9\).*hello-cwinmux/.test(readMainLog())
  );

  // --- (c) OSC 0 title + titlebar text --------------------------------------
  // The stock ~/.bashrc resets the title on every prompt (PS1 has \e]0;...),
  // so hold the shell for 2s after setting ours and poll fast in that window.
  await page.keyboard.type("printf '\\033]0;my-title\\007' && sleep 2", { delay: 15 });
  await page.keyboard.press("Enter");
  const titlebarText = await waitFor(async () => {
    const t = await page.locator(".titlebar-title-text").textContent().catch(() => null);
    return t === "my-title" ? t : undefined;
  }, 10_000, 50);
  check("(c) titlebar strip text updated to my-title", Boolean(titlebarText));
  const titleEvent = await waitFor(async () => {
    const evs = await getEvents();
    return evs.find((e) => e.kind === "title" && e.title === "my-title");
  }, 5_000);
  check("(c) title event my-title in OSC event log", Boolean(titleEvent));

  // --- (d) theme applied -----------------------------------------------------
  const cssBg = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--cmux-terminal-bg").trim()
  );
  check(
    "(d) --cmux-terminal-bg equals default dark background",
    cssBg.toLowerCase() === DEFAULT_DARK_BG,
    `var=${cssBg || "(unset)"} expected=${DEFAULT_DARK_BG}`
  );
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check("(d) body background follows theme", bodyBg === "rgb(30, 30, 30)", bodyBg);
  const themeLine = readMainLog().match(/\[cmux-win\] theme resolved: .*/)?.[0];
  check(
    "(d) main resolved the stock dark theme",
    themeLine === "[cmux-win] theme resolved: Apple System Colors (dark)",
    themeLine ?? "no theme line"
  );
  await sleep(2_200); // let the title-test `sleep 2` prompt come back
  const themeShot = join(shotsDir, "m1-01-theme.png");
  await page.screenshot({ path: themeShot });

  // --- (+) serialize hook (WebGL-safe buffer assert) -------------------------
  await page.keyboard.type("echo serialize-\"check\"-ok", { delay: 15 });
  await page.keyboard.press("Enter");
  const serialized = await waitFor(async () => {
    const s = await page.evaluate(
      (id) => window.cwinmuxTest.serialize(id),
      surfaceId
    );
    // Only echo output has the exact string (typed line carries quotes).
    return s && s.includes("serialize-check-ok") ? true : undefined;
  }, 10_000);
  check("(+) serialize addon exposes buffer via test hook", Boolean(serialized));

  // --- (e) find bar -----------------------------------------------------------
  await page.click(".xterm");
  await page.keyboard.press("Control+f");
  const findBarVisible = await waitFor(
    () => page.locator(".find-bar").isVisible().catch(() => false),
    5_000
  );
  check("(e) Ctrl+F opens find bar overlay", Boolean(findBarVisible));

  await page.keyboard.type("cwinmux", { delay: 20 }); // input is autofocused
  const inputValue = await page.locator(".find-bar .find-input").inputValue().catch(() => "");
  check("(e) query typed into find input", inputValue === "cwinmux", `value=${inputValue}`);

  // Search decorations are DOM overlay elements even under WebGL.
  const highlighted = await waitFor(async () => {
    const n = await page.locator(".xterm-decoration").count().catch(() => 0);
    return n > 0 ? n : undefined;
  }, 5_000);
  check(
    "(e) search decorations highlight matches",
    Boolean(highlighted),
    highlighted ? `${highlighted} decoration(s)` : "none found"
  );

  const findShot = join(shotsDir, "m1-02-findbar.png");
  await page.screenshot({ path: findShot });

  await page.keyboard.press("Escape");
  const findBarGone = await waitFor(async () => {
    const n = await page.locator(".find-bar").count().catch(() => 1);
    return n === 0 ? true : undefined;
  }, 5_000);
  check("(e) Escape closes find bar", Boolean(findBarGone));

  // --- screenshots non-trivial -------------------------------------------------
  for (const shot of [themeShot, findShot]) {
    const size = existsSync(shot) ? statSync(shot).size : 0;
    check(`screenshot non-trivial: ${shot.split("/").pop()}`, size > 8_000, `${size} bytes`);
  }

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n[m1] ${results.length - failed.length}/${results.length} assertions passed` +
      ` (GL mode: ${glMode})`
  );
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m1 test watchdog (180s) fired");
  process.exit(1);
}, 180_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m1 test crashed — ${err.stack || err}`);
  process.exit(1);
});
