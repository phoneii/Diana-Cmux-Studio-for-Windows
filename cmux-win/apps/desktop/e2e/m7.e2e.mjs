// m7.e2e.mjs — M7: config system, rebindable shortcuts, settings window,
// events stream, notification toggle, and platform integration (tray / global
// hotkey / app menu registered without error under xvfb).
//
// Harness matches the other suites (built bundle under Xvfb via playwright
// _electron). The app owns a TEMP cmux.json via CWINMUX_CONFIG_PATH so config
// writes are observable on disk and start from a clean slate.
//
// Asserts:
//   1. Platform APIs registered without error (tray / global hotkey / app menu
//      log lines in the main process — not a visual tray).
//   2. `cwinmux events` streams a workspace.created event when a workspace is
//      made over the socket (live subscribe → trigger → observe).
//   3. Custom shortcut: config set shortcuts.bindings.newTab = ctrl+alt+t →
//      live reload → old chord (ctrl+n) inert, new chord (ctrl+alt+t) works.
//   4. Theme override via config (theme name from the catalog) → the terminal
//      background CSS var changes.
//   5. Settings window opens (Ctrl+, catalog action), sections render, the
//      shortcut recorder rebinds an action and cmux.json gains the cmux-syntax
//      entry, the theme picker switches theme (screenshot m7-01-settings.png).
//   6. Notification toggle flips behavior (suppressOnlyFocusedSurface).
import { _electron as electron } from "playwright";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, existsSync, mkdtempSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, "..");
const repoRoot = resolve(__dirname, "../../..");
const shotsDir = join(__dirname, "screenshots");
mkdirSync(shotsDir, { recursive: true });

const ELECTRON_TEE = join(__dirname, "electron-tee.sh");
const MAIN_LOG = join(shotsDir, "m7-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m7-${process.pid}.sock`);
const CONFIG_DIR = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m7-cfg-${process.pid}-`));
const CONFIG_PATH = join(CONFIG_DIR, "cmux.json");
const WEBGL_FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const FALLBACK_FLAGS = ["--disable-gpu"];

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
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
const readMainLog = () => {
  try {
    return readFileSync(MAIN_LOG, "utf8");
  } catch {
    return "";
  }
};
const readConfig = () => {
  try {
    return existsSync(CONFIG_PATH) ? readFileSync(CONFIG_PATH, "utf8") : "";
  } catch {
    return "";
  }
};

async function launch(flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    CWINMUX_NO_RESTORE: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
    CWINMUX_SOCKET_PATH: SOCK,
    CWINMUX_CONFIG_PATH: CONFIG_PATH,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CMUX_SOCKET_PATH;
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

async function cli(...args) {
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 15_000,
  });
  return stdout.trim();
}

const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const surfaces = (page) => page.evaluate(() => window.cwinmuxTest.surfaces());
const focusedSurface = (page) => page.evaluate(() => window.cwinmuxTest.focusedSurface());
const rendererConfig = (page) => page.evaluate(() => window.cwinmuxTest.config());
const notif = (page) => page.evaluate(() => window.cwinmuxTest.notifications());
const wsCount = async (page) => (await layout(page)).workspaces.length;
const cssVar = (page, name) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

/** Dispatch a synthetic keydown on document.body (hits the window dispatch layer). */
async function press(page, code, key, mods = {}) {
  await page.evaluate(
    ({ code, key, mods }) => {
      const ev = new KeyboardEvent("keydown", {
        code,
        key,
        ctrlKey: !!mods.ctrl,
        altKey: !!mods.alt,
        shiftKey: !!mods.shift,
        metaKey: false,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(ev);
    },
    { code, key, mods },
  );
  await sleep(120);
}

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m7] WebGL-flag launch failed (${err.message}); retrying --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m7] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));
  await waitFor(() => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0], 15_000);
  await page.waitForFunction(() => Boolean(window.cwinmuxTest) && window.cwinmuxTest.surfaces().length > 0, {
    timeout: 20_000,
  });
  await sleep(400);

  // --- 1. platform integration registered without error ----------------------
  const log = readMainLog();
  check("tray API registered (or gracefully unavailable) without crash",
    /\[cmux-win\] tray (registered|unavailable)/.test(log), (log.match(/\[cmux-win\] tray[^\n]*/) ?? [""])[0]);
  check("global hotkey registered (or gracefully unavailable)",
    /\[cmux-win\] global hotkey (registered|unbound|registration rejected|unavailable)/.test(log),
    (log.match(/\[cmux-win\] global hotkey[^\n]*/) ?? [""])[0]);
  check("native app menu installed", /\[cmux-win\] app menu installed/.test(log));

  // --- 2. events stream: workspace.created ----------------------------------
  const eventsProc = spawn(process.execPath, [CLI, "--socket", SOCK, "events", "--category", "workspace"], {
    timeout: 30_000,
  });
  let eventsOut = "";
  eventsProc.stdout.on("data", (d) => (eventsOut += d.toString()));
  eventsProc.stderr.on("data", (d) => console.log(`[events-cli] ${d}`));
  // Wait for the ack frame before triggering, so the created event is live.
  const gotAck = await waitFor(() => (eventsOut.includes('"type":"ack"') ? true : undefined), 8_000);
  check("`cwinmux events` opened the stream (ack frame)", Boolean(gotAck));
  await cli("new-workspace", "--title", "m7-events");
  const gotCreated = await waitFor(() => {
    for (const line of eventsOut.split("\n")) {
      if (!line.trim()) continue;
      try {
        const f = JSON.parse(line);
        if (f.type === "event" && f.name === "workspace.created") return f;
      } catch { /* partial line */ }
    }
    return undefined;
  }, 10_000);
  check("events stream delivered a workspace.created event", Boolean(gotCreated),
    gotCreated ? `seq=${gotCreated.seq}` : "not seen");
  eventsProc.kill("SIGKILL");

  // --- 3. custom shortcut: config set → live reload → chord swap -------------
  const before = await wsCount(page);
  await press(page, "KeyN", "n", { ctrl: true }); // default newTab = ctrl+n
  const afterDefault = await waitFor(async () => ((await wsCount(page)) > before ? true : undefined), 4_000);
  check("default newTab chord (Ctrl+N) creates a workspace", Boolean(afterDefault),
    `${before} -> ${await wsCount(page)}`);

  await cli("config", "set", "shortcuts.bindings.newTab", "ctrl+alt+t");
  const reloaded = await waitFor(
    async () => ((await rendererConfig(page)).shortcutBindings?.newTab === "ctrl+alt+t" ? true : undefined),
    8_000,
  );
  check("config set live-reloaded into the renderer (shortcutBindings.newTab)", Boolean(reloaded));
  // Config file gained the entry in cmux syntax.
  const cfgText = readConfig();
  check("cmux.json gained the newTab override (ctrl+alt+t)", /"newTab"\s*:\s*"ctrl\+alt\+t"/.test(cfgText),
    cfgText.replace(/\s+/g, " ").slice(0, 120));

  const c1 = await wsCount(page);
  await press(page, "KeyN", "n", { ctrl: true }); // old chord now inert
  await sleep(400);
  const c2 = await wsCount(page);
  check("old chord (Ctrl+N) is now inert after rebind", c2 === c1, `${c1} -> ${c2}`);
  await press(page, "KeyT", "t", { ctrl: true, alt: true }); // new chord
  const grew = await waitFor(async () => ((await wsCount(page)) > c2 ? true : undefined), 4_000);
  check("new chord (Ctrl+Alt+T) creates a workspace", Boolean(grew), `${c2} -> ${await wsCount(page)}`);

  // --- 4. theme override via config -----------------------------------------
  const bgBefore = await cssVar(page, "--cmux-terminal-bg");
  const themeName = await page.evaluate(async (bg) => {
    const list = await window.cwinmux.listThemes();
    const dark = list.filter((t) => t.type === "dark" && t.background.toLowerCase() !== bg.toLowerCase());
    return dark.length > 0 ? dark[0].name : (list[0]?.name ?? null);
  }, bgBefore);
  check("theme catalog is available (picked a theme)", Boolean(themeName), themeName ?? "none");
  if (themeName) {
    await cli("config", "set", "app.theme", themeName);
    const bgChanged = await waitFor(async () => {
      const bg = await cssVar(page, "--cmux-terminal-bg");
      return bg && bg.toLowerCase() !== bgBefore.toLowerCase() ? bg : undefined;
    }, 8_000);
    check("theme override changed the terminal background CSS var", Boolean(bgChanged),
      `${bgBefore} -> ${bgChanged ?? "unchanged"}`);
    check("renderer config mirrors app.theme override",
      (await rendererConfig(page)).app.theme === themeName);
  }

  // --- 5. settings window ----------------------------------------------------
  const settingsWaiter = app.waitForEvent("window", { timeout: 12_000 }).catch(() => null);
  await press(page, "Comma", ",", { ctrl: true }); // openSettings (Ctrl+,)
  let settingsPage = await settingsWaiter;
  if (!settingsPage) {
    // Fallback: open via the CLI control method.
    await cli("settings", "open");
    settingsPage = await app.waitForEvent("window", { timeout: 8_000 }).catch(() => null);
  }
  check("Settings window opened", Boolean(settingsPage));
  if (settingsPage) {
    settingsPage.on("console", (m) => console.log(`[settings] ${m.type()}: ${m.text()}`));
    await settingsPage.waitForSelector('[data-testid="settings-root"]', { timeout: 12_000 });
    const navCount = await settingsPage.locator("[data-settings-section]").count();
    check("settings sections render (nav items)", navCount >= 5, `${navCount} sections`);

    // Theme picker present on the General section (default).
    await settingsPage.waitForSelector('[data-testid="theme-grid"]', { timeout: 8_000 }).catch(() => {});
    const swatches = await settingsPage.locator("[data-theme-name]").count();
    check("theme picker shows swatches", swatches > 0, `${swatches} themes`);

    const settingsShot = join(shotsDir, "m7-01-settings.png");
    await settingsPage.screenshot({ path: settingsShot }).catch(() => {});
    check("screenshot non-trivial: m7-01-settings.png",
      existsSync(settingsShot) && statSync(settingsShot).size > 3_000,
      existsSync(settingsShot) ? `${statSync(settingsShot).size} bytes` : "missing");

    // Theme picker switches the theme (write app.theme via the swatch click).
    const firstSwatch = settingsPage.locator("[data-theme-name]").first();
    const swatchName = await firstSwatch.getAttribute("data-theme-name");
    await firstSwatch.click();
    const pickedTheme = await waitFor(
      async () => ((await rendererConfig(page)).app.theme === swatchName ? true : undefined),
      8_000,
    );
    check("theme picker switched the theme via config", Boolean(pickedTheme), swatchName ?? "");

    // Keyboard section: rebind an action with the recorder → cmux.json entry.
    await settingsPage.locator('[data-settings-section="keyboard"]').click();
    await settingsPage.waitForSelector('[data-shortcut-row="find"]', { timeout: 8_000 });
    await settingsPage.locator('[data-testid="chord-find"]').click();
    await settingsPage.waitForSelector('[data-testid="recorder-find"]', { timeout: 5_000 });
    await settingsPage.evaluate(() => {
      const el = document.querySelector('[data-testid="recorder-find"]');
      if (!el) return;
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyR",
          key: "r",
          ctrlKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const boundFind = await waitFor(() => {
      const t = readConfig();
      return /"find"\s*:\s*"opt\+ctrl\+r"/.test(t) ? t : undefined;
    }, 8_000);
    check("shortcut recorder wrote the rebind to cmux.json in cmux syntax (opt+ctrl+r)",
      Boolean(boundFind), boundFind ? "found" : (readConfig().replace(/\s+/g, " ").slice(0, 160)));
  }

  // --- 6. notification toggle: suppressOnlyFocusedSurface --------------------
  // Focus the main window; split so a non-focused surface exists.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((win) => !win.getURL().includes("settings"));
    w?.show();
    w?.focus();
  }).catch(() => {});
  await page.bringToFront().catch(() => {});
  await sleep(300);

  const sidsBefore = await surfaces(page);
  await press(page, "Equal", "=", { alt: true, shift: true }); // splitRight
  await waitFor(async () => ((await surfaces(page)).length > sidsBefore.length ? true : undefined), 5_000);
  const allSids = await surfaces(page);
  const newSid = allSids.find((s) => !sidsBefore.includes(s));
  const focusedSid = allSids.find((s) => sidsBefore.includes(s)) ?? allSids[0];
  await press(page, "ArrowLeft", "ArrowLeft", { ctrl: true, alt: true }); // focusLeft → original
  await sleep(300);
  check("split created a second surface for the toggle test", Boolean(newSid && focusedSid), `${allSids.join(",")}`);

  if (newSid) {
    // Turn suppression ON: a non-focused surface's banner stays unread.
    await cli("config", "set", "notifications.suppressOnlyFocusedSurface", "true");
    await waitFor(
      async () => ((await rendererConfig(page)).notifications.suppressOnlyFocusedSurface ? true : undefined),
      6_000,
    );
    await cli("notify", "--surface", newSid, "--title", "m7-suppress-on", "--body", "b");
    const keptUnread = await waitFor(async () => {
      const v = await notif(page);
      const rows = v.notifications.filter((n) => n.surfaceId === newSid && n.title === "m7-suppress-on");
      return rows.length === 1 && rows[0].read === false ? v : undefined;
    }, 6_000);
    check("suppressOnlyFocusedSurface=true keeps a non-focused surface unread", Boolean(keptUnread));

    // Turn suppression OFF: the focus withdraw now clears the visible workspace.
    await cli("config", "set", "notifications.suppressOnlyFocusedSurface", "false");
    const withdrawn = await waitFor(async () => {
      const v = await notif(page);
      const rows = v.notifications.filter((n) => n.surfaceId === newSid && n.title === "m7-suppress-on");
      return rows.length === 1 && rows[0].read === true ? v : undefined;
    }, 8_000);
    check("suppressOnlyFocusedSurface=false withdraws the visible-workspace banner (read)",
      Boolean(withdrawn));
  }

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[m7] ${results.length - failed.length}/${results.length} assertions passed (GL mode: ${glMode})`);
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m7 test watchdog (300s) fired");
  process.exit(1);
}, 300_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m7 test crashed — ${err.stack || err}`);
  process.exit(1);
});
