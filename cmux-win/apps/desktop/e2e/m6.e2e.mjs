// m6.e2e.mjs — M6: in-app browser + reused cmux panels (markdown / diff) +
// passive CDP proxy.
//
// Same harness as the other suites (built bundle under Xvfb via playwright
// _electron; the main renderer is a Page; the composited panels are native
// WebContentsViews driven by main, so panel DOM is asserted via
// app.evaluate(({ webContents }) => wc.executeJavaScript(...)) and captured via
// wc.capturePage() — page.screenshot only covers the renderer, not the native
// overlay views).
//
// Asserts:
//   1. Browser: a local HTTP page opens in a browser pane; the address bar
//      shows the URL + title; navigating A→B then back/forward works;
//      `cwinmux browser open` creates a pane and browser.get-url returns it.
//      (screenshot m6-01-browser.png — the browser view's capturePage.)
//   2. Markdown: `cwinmux markdown <fixture.md>` renders; the reused cmux
//      markdown viewer's <h1> text is read from the view. (m6-02-markdown.png)
//   3. Diff: `cwinmux diff --cwd <repo>` renders a real git diff; the diff
//      viewer shows the changed file. (m6-03-diff.png)
//   4. CDP proxy (CWINMUX_CDP_PROXY=1): GET /json/list returns the browser
//      pane target; a WS upgrade with a web Origin is rejected (403).
//   5. Session restore round-trip: the browser pane's URL survives relaunch.
import { _electron as electron } from "playwright";
import { execFile } from "node:child_process";
import http from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  statSync,
} from "node:fs";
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
const MAIN_LOG = join(shotsDir, "m6-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m6-${process.pid}.sock`);
const USER_DATA = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m6-ud-${process.pid}-`));
const PORT = 41000 + (process.pid % 15000);
const CDP_PORT = 9222;

const WEBGL_FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const FALLBACK_FLAGS = ["--disable-gpu"];

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, stepMs = 250) {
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

// --- local test site --------------------------------------------------------
function page(title, heading) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${heading}</h1><p>cwinmux m6 fixture</p></body></html>`;
}
function startSite() {
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === "/b") res.end(page("Page B · cwinmux e2e", "Bravo"));
    else res.end(page("Page A · cwinmux e2e", "Alpha"));
  });
  return new Promise((r) => server.listen(PORT, "127.0.0.1", () => r(server)));
}

// --- launch -----------------------------------------------------------------
async function launch(flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
    CWINMUX_SOCKET_PATH: SOCK,
    CWINMUX_CDP_PROXY: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CMUX_SOCKET_PATH;
  // Restore is exercised in phase 5, so must not inherit a disable flag.
  delete env.CWINMUX_NO_RESTORE;
  delete env.CMUX_NO_RESTORE;
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", `--user-data-dir=${USER_DATA}`, ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}
async function launchWithFallback() {
  let app;
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
    return { app, glMode: "swiftshader-webgl" };
  } catch (err) {
    console.warn(`[m6] WebGL-flag launch failed (${err.message}); retrying --disable-gpu`);
    try { await app?.close(); } catch {}
    app = await launch(FALLBACK_FLAGS);
    return { app, glMode: "disable-gpu" };
  }
}

async function cli(...args) {
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 20_000,
  });
  return stdout.trim();
}

async function bootWindow(app) {
  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));
  await waitFor(() => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0], 15_000);
  await page.waitForFunction(
    () => Boolean(window.cwinmuxTest) && window.cwinmuxTest.surfaces().length > 0,
    { timeout: 20_000 },
  );
  return page;
}

const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());

/** Read a panel view's DOM by running JS in the matching WebContents (main). */
async function evalPanel(app, urlSubstr, expr) {
  return app.evaluate(
    async ({ webContents }, { urlSubstr, expr }) => {
      for (const wc of webContents.getAllWebContents()) {
        let url = "";
        try { url = wc.getURL(); } catch { /* ignore */ }
        if (url.includes(urlSubstr)) {
          try { return await wc.executeJavaScript(expr); } catch (e) { return `ERR:${e.message}`; }
        }
      }
      return null;
    },
    { urlSubstr, expr },
  );
}

/** Capture a panel view (native overlay) to PNG. */
async function capturePanel(app, urlSubstr, outPath) {
  const dataUrl = await app.evaluate(async ({ webContents }, { urlSubstr }) => {
    for (const wc of webContents.getAllWebContents()) {
      let url = "";
      try { url = wc.getURL(); } catch { /* ignore */ }
      if (url.includes(urlSubstr)) {
        const img = await wc.capturePage();
        return img.toDataURL();
      }
    }
    return null;
  }, { urlSubstr });
  if (!dataUrl) return 0;
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, "");
  const buf = Buffer.from(b64, "base64");
  writeFileSync(outPath, buf);
  return buf.length;
}

// --- CDP proxy probes -------------------------------------------------------
function httpGetJson(path) {
  return new Promise((resolve2, reject) => {
    const req = http.get({ host: "127.0.0.1", port: CDP_PORT, path }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve2({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.setTimeout(4000, () => req.destroy(new Error("timeout")));
  });
}
/** Attempt a WS upgrade with a given Origin; resolve the HTTP status/outcome. */
function wsUpgrade(origin) {
  return new Promise((resolve2) => {
    const headers = {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    };
    if (origin) headers.Origin = origin;
    const req = http.request({ host: "127.0.0.1", port: CDP_PORT, path: "/devtools/page/1", headers });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve2({ upgraded: true, status: res.statusCode });
    });
    req.on("response", (res) => {
      res.resume();
      resolve2({ upgraded: false, status: res.statusCode });
    });
    req.on("error", () => resolve2({ upgraded: false, status: 0 }));
    req.setTimeout(4000, () => {
      req.destroy();
      resolve2({ upgraded: false, status: 0 });
    });
    req.end();
  });
}

// --- git diff fixture -------------------------------------------------------
async function makeDiffRepo() {
  const dir = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m6-repo-${process.pid}-`));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "cwinmux",
    GIT_AUTHOR_EMAIL: "e2e@cwinmux.test",
    GIT_COMMITTER_NAME: "cwinmux",
    GIT_COMMITTER_EMAIL: "e2e@cwinmux.test",
    HOME: dir,
  };
  const git = (args) => execFileP("git", ["-C", dir, ...args], { env });
  await git(["init", "-q"]);
  await git(["config", "user.email", "e2e@cwinmux.test"]);
  await git(["config", "user.name", "cwinmux"]);
  writeFileSync(join(dir, "hello.txt"), "line one\nline two\nline three\n");
  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", "init"]);
  // Unstaged modification so `git diff` (working tree vs index) shows a change.
  writeFileSync(join(dir, "hello.txt"), "line one\nline two CHANGED\nline three\nline four ADDED\n");
  return dir;
}

async function main() {
  const site = await startSite();
  const urlA = `http://127.0.0.1:${PORT}/a`;
  const urlB = `http://127.0.0.1:${PORT}/b`;

  const { app, glMode } = await launchWithFallback();
  console.log(`[m6] launched with GL mode: ${glMode}`);
  let page = await bootWindow(app);
  await sleep(800);

  // --- 1. browser pane -------------------------------------------------------
  const openOut = await cli("browser", "open", urlA, "--json").catch((e) => `ERR:${e.message}`);
  let openJson = null;
  try { openJson = JSON.parse(openOut); } catch { /* not json */ }
  const browserSurface = openJson?.surface_id ?? openJson?.surface_ref ?? null;
  check(
    "`cwinmux browser open <url>` created a browser pane",
    Boolean(browserSurface && /^surface:\d+$/.test(browserSurface)),
    browserSurface ? String(browserSurface) : openOut.slice(0, 120),
  );

  // The browser surface shows up in the layout as a non-terminal leaf.
  const grew = await waitFor(async () => {
    const l = await layout(page);
    const ids = l.workspaces.flatMap((w) => flatten(w.tree));
    return ids.includes(browserSurface) ? l : undefined;
  }, 8_000);
  check("browser surface present in the workspace layout", Boolean(grew));

  // Address bar reflects URL + title once the page commits.
  const chromeSel = `.browser-chrome[data-surface-id="${browserSurface}"]`;
  await page.waitForSelector(chromeSel, { state: "visible", timeout: 8_000 }).catch(() => {});
  const omniValue = await waitFor(async () => {
    const v = await page.locator(`${chromeSel} .browser-omnibar`).inputValue().catch(() => "");
    return v && v.includes(`127.0.0.1:${PORT}`) ? v : undefined;
  }, 12_000);
  check("address bar shows the committed URL", Boolean(omniValue), omniValue ?? "empty");
  const titleText = await waitFor(async () => {
    const t = await page.locator(`${chromeSel} [data-testid="browser-title"]`).textContent().catch(() => "");
    return t && /Alpha|Page A/i.test(t) ? t : undefined;
  }, 12_000);
  check("address bar shows the page title", Boolean(titleText), titleText ?? "no title");

  // browser.get-url over the socket returns the committed URL.
  const getUrlA = await waitFor(async () => {
    const u = await cli("browser", "get-url", "--surface", browserSurface).catch(() => "");
    return u.includes("/a") ? u : undefined;
  }, 10_000);
  check("browser.get-url returns the current URL", Boolean(getUrlA), getUrlA ?? "empty");

  // Navigate A → B, then back, then forward.
  await cli("browser", "navigate", urlB, "--surface", browserSurface);
  const atB = await waitFor(async () => {
    const u = await cli("browser", "get-url", "--surface", browserSurface).catch(() => "");
    return u.includes("/b") ? u : undefined;
  }, 10_000);
  check("browser navigate A→B updates get-url", Boolean(atB), atB ?? "not B");

  await cli("browser", "back", "--surface", browserSurface);
  const backToA = await waitFor(async () => {
    const u = await cli("browser", "get-url", "--surface", browserSurface).catch(() => "");
    return u.includes("/a") ? u : undefined;
  }, 10_000);
  check("browser back returns to A", Boolean(backToA), backToA ?? "not A");

  await cli("browser", "forward", "--surface", browserSurface);
  const fwdToB = await waitFor(async () => {
    const u = await cli("browser", "get-url", "--surface", browserSurface).catch(() => "");
    return u.includes("/b") ? u : undefined;
  }, 10_000);
  check("browser forward returns to B", Boolean(fwdToB), fwdToB ?? "not B");

  const browserShot = join(shotsDir, "m6-01-browser.png");
  const browserShotSize = await capturePanel(app, `127.0.0.1:${PORT}`, browserShot);
  check("screenshot non-trivial: m6-01-browser.png", browserShotSize > 2_000, `${browserShotSize} bytes`);

  // --- 2. markdown pane ------------------------------------------------------
  const mdDir = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m6-md-${process.pid}-`));
  const mdFile = join(mdDir, "note.md");
  writeFileSync(mdFile, "# Marmalade Heading\n\nSome **bold** text and a `code` span.\n");
  const mdOut = await cli("markdown", mdFile).catch((e) => `ERR:${e.message}`);
  check("`cwinmux markdown <file>` returned a surface handle", /^surface:\d+$/.test(mdOut.trim()), mdOut.slice(0, 80));

  const mdHeading = await waitFor(async () => {
    const h = await evalPanel(
      app,
      "markdown.html",
      '(document.querySelector("#content h1")||document.querySelector("h1")||{}).textContent||""',
    );
    return h && h.includes("Marmalade") ? h : undefined;
  }, 15_000);
  check("markdown viewer rendered the fixture heading", Boolean(mdHeading), mdHeading ?? "not rendered");

  const mdShot = join(shotsDir, "m6-02-markdown.png");
  const mdShotSize = await capturePanel(app, "markdown.html", mdShot);
  check("screenshot non-trivial: m6-02-markdown.png", mdShotSize > 2_000, `${mdShotSize} bytes`);

  // --- 3. diff pane ----------------------------------------------------------
  const repo = await makeDiffRepo();
  const diffOut = await cli("diff", "--cwd", repo).catch((e) => `ERR:${e.message}`);
  check("`cwinmux diff --cwd <repo>` returned a surface handle", /^surface:\d+$/.test(diffOut.trim()), diffOut.slice(0, 80));

  const diffText = await waitFor(async () => {
    const t = await evalPanel(
      app,
      "diff.html",
      '(document.querySelector("[data-testid=diff-file-header]")||{}).textContent||document.body.innerText||""',
    );
    return t && t.includes("hello.txt") ? t : undefined;
  }, 15_000);
  check("diff viewer rendered the changed file (hello.txt)", Boolean(diffText), (diffText ?? "").slice(0, 60));
  const diffBody = await evalPanel(app, "diff.html", 'document.body.innerText||""');
  check(
    "diff viewer shows the added/changed lines",
    Boolean(diffBody && diffBody.includes("CHANGED") && diffBody.includes("ADDED")),
    (diffBody ?? "").slice(0, 80),
  );

  const diffShot = join(shotsDir, "m6-03-diff.png");
  const diffShotSize = await capturePanel(app, "diff.html", diffShot);
  check("screenshot non-trivial: m6-03-diff.png", diffShotSize > 2_000, `${diffShotSize} bytes`);

  // --- 4. CDP proxy ----------------------------------------------------------
  const jsonList = await waitFor(async () => {
    try {
      const r = await httpGetJson("/json/list");
      if (r.status !== 200) return undefined;
      const arr = JSON.parse(r.body);
      return Array.isArray(arr) && arr.some((t) => String(t.url).includes(`127.0.0.1:${PORT}`)) ? arr : undefined;
    } catch {
      return undefined;
    }
  }, 10_000);
  check(
    "CDP /json/list returns the browser pane target",
    Boolean(jsonList),
    jsonList ? `targets=${jsonList.length}` : "no target / proxy off",
  );
  const okOrigin = await wsUpgrade(undefined); // native client: no Origin → allowed
  check("CDP WS upgrade with NO Origin is allowed", okOrigin.upgraded === true, `upgraded=${okOrigin.upgraded} status=${okOrigin.status}`);
  const badOrigin = await wsUpgrade("http://evil.example");
  check(
    "CDP WS upgrade with a web Origin is rejected (403)",
    badOrigin.upgraded === false && badOrigin.status === 403,
    `upgraded=${badOrigin.upgraded} status=${badOrigin.status}`,
  );

  // --- 5. session restore round-trip ----------------------------------------
  // Ensure the browser pane is at B, flush a full snapshot, relaunch same UD.
  await cli("browser", "navigate", urlB, "--surface", browserSurface).catch(() => {});
  await waitFor(async () => {
    const u = await cli("browser", "get-url", "--surface", browserSurface).catch(() => "");
    return u.includes("/b") ? u : undefined;
  }, 8_000);
  await page.evaluate(() => window.cwinmuxTest.flushSession());
  await sleep(1200);
  await app.close().catch(() => {});
  await sleep(1500);

  const relaunch = await launchWithFallback();
  const app2 = relaunch.app;
  page = await bootWindow(app2);
  await sleep(1500);

  const restored = await waitFor(async () => {
    const l = await layout(page);
    // A browser surface restored with the saved URL reloads /b.
    for (const w of l.workspaces) {
      for (const sid of flatten(w.tree)) {
        const u = await cli("browser", "get-url", "--surface", sid).catch(() => "");
        if (u.includes("/b")) return { sid, u };
      }
    }
    return undefined;
  }, 20_000);
  check(
    "session restore reopened the browser pane at its saved URL",
    Boolean(restored),
    restored ? `${restored.sid} → ${restored.u}` : "no restored browser at /b",
  );

  await app2.close().catch(() => {});
  await new Promise((r) => site.close(r));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[m6] ${results.length - failed.length}/${results.length} assertions passed (GL mode: ${glMode})`);
  if (failed.length > 0) process.exitCode = 1;
}

function flatten(node, out = []) {
  if (!node) return out;
  if (node.type === "leaf") out.push(node.surfaceId);
  else {
    flatten(node.first, out);
    flatten(node.second, out);
  }
  return out;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m6 test watchdog (360s) fired");
  process.exit(1);
}, 360_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m6 test crashed — ${err.stack || err}`);
  process.exit(1);
});
