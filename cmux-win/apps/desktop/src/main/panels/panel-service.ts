/**
 * PanelService (M6) — the main-process owner of composited WebContentsView
 * panels: the in-app browser plus the reused cmux markdown + diff viewers.
 *
 * Compositing model (mirrors how cmux layers native panels over its Ghostty
 * surfaces): the workspace layout + geometry live in the RENDERER. It pushes
 * the full set of live panel surfaces — each with its pane content rect and
 * whether its workspace is visible — over `panel:sync`. This service reconciles
 * that into a set of native WebContentsViews parented to the window's
 * contentView: creating a view the first time a panel surface appears, moving
 * it to the reported rect (DIP == CSS px at the window origin), and hiding it
 * when its workspace is inactive or a full-window overlay is open. The renderer
 * coalesces `panel:sync` to one message per animation frame, so a divider drag
 * never storms IPC. The terminal keystroke path is untouched — panels have no
 * PTY and never load the SessionHost.
 *
 * Each kind drives its view differently:
 *   - browser  : loadURL into a `persist:cwinmux-browser` partition (sandboxed,
 *                no preload for untrusted web content); nav-state pushed back to
 *                the renderer's address bar; window.open → same-pane navigation.
 *   - markdown : loads the reused cmux markdown viewer (Resources/markdown-viewer
 *                shell.html, built into resources/webviews/markdown.html) and
 *                calls window.__cmuxRenderMarkdown; fs.watch drives live reload.
 *   - diff     : loads resources/webviews/diff.html and feeds a `git diff`
 *                through window.cmuxAgentBridge (the reused webviews bridge
 *                contract) provided by the panel preload.
 */
import {
  WebContentsView,
  ipcMain,
  dialog,
  nativeTheme,
  type BrowserWindow,
  type WebContents,
} from "electron";
import { execFile } from "node:child_process";
import { existsSync, readFile, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import {
  Channels,
  type BrowserNavCommand,
  type BrowserSurfaceState,
  type PanelKind,
  type PanelSyncItem,
  type ThemePayload,
} from "../../shared/ipc";

/** Resolve where the built panel viewers live (dev tree vs packaged resources). */
export function resolveWebviewsDir(resourcesPath: string | undefined): string {
  // dev: dist/main/../../resources/webviews ; packaged: resources/webviews.
  const devDir = join(__dirname, "../../resources/webviews");
  if (existsSync(devDir)) return devDir;
  if (resourcesPath) {
    const packaged = join(resourcesPath, "webviews");
    if (existsSync(packaged)) return packaged;
  }
  return devDir;
}

const BROWSER_PARTITION = "persist:cwinmux-browser";
const MARKDOWN_RELOAD_DEBOUNCE_MS = 150;

interface PanelView {
  surfaceId: string;
  kind: PanelKind;
  view: WebContentsView;
  attached: boolean;
  visible: boolean;
  /** Last bounds applied (skip redundant setBounds). */
  bounds: { x: number; y: number; width: number; height: number } | null;
  /** Latest browser nav state (for late address-bar mounts + get-url). */
  state: BrowserSurfaceState | null;
  /** markdown: absolute file path; diff: git working directory. */
  filePath: string | null;
  /** markdown live-reload watcher. */
  watcher: FSWatcher | null;
  reloadTimer: NodeJS.Timeout | null;
}

export interface PanelServiceOptions {
  /** process.resourcesPath (packaged) — dev falls back to the source tree. */
  resourcesPath?: string;
  /** Current resolved theme (drives nativeTheme + the diff viewer appearance). */
  getTheme?: () => ThemePayload | null;
}

export class PanelService {
  private readonly views = new Map<string, PanelView>();
  private readonly webviewsDir: string;
  private readonly panelPreload: string;
  private disposed = false;
  /** Most-recently interacted browser surface (the CDP proxy target). */
  private lastBrowserSurface: string | null = null;

  constructor(
    private readonly win: BrowserWindow,
    private readonly opts: PanelServiceOptions = {},
  ) {
    this.webviewsDir = resolveWebviewsDir(opts.resourcesPath);
    // Panel preload sits next to the main/preload bundles (dist/preload/panel.cjs).
    this.panelPreload = join(__dirname, "../preload/panel.cjs");
  }

  registerIpc(): void {
    ipcMain.on(Channels.panelSync, (_e, items: PanelSyncItem[]) => {
      if (Array.isArray(items)) this.reconcile(items);
    });
    ipcMain.on(Channels.panelDestroy, (_e, surfaceId: string) => {
      this.destroy(surfaceId);
    });
    ipcMain.on(Channels.browserNav, (_e, cmd: BrowserNavCommand) => {
      this.navigate(cmd);
    });
    ipcMain.handle(Channels.browserGet, (_e, surfaceId: string) => this.getState(surfaceId));
    ipcMain.handle(Channels.markdownPick, async () => {
      const result = await dialog.showOpenDialog(this.win, {
        title: "Open Markdown File",
        properties: ["openFile"],
        filters: [{ name: "Markdown", extensions: ["md", "markdown", "mkd", "mdx"] }],
      });
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    });
  }

  // MARK: - reconcile (panel:sync)

  private reconcile(items: PanelSyncItem[]): void {
    if (this.disposed) return;
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.surfaceId);
      let pv = this.views.get(item.surfaceId);
      if (!pv) {
        pv = this.createView(item);
        if (!pv) continue;
      }
      this.applyLayout(pv, item);
    }
    // Views whose surface disappeared from the sync are hidden (not destroyed —
    // an explicit panel:destroy handles removal; this guards transient gaps).
    for (const [id, pv] of this.views) {
      if (!seen.has(id)) this.setVisible(pv, false);
    }
  }

  private applyLayout(pv: PanelView, item: PanelSyncItem): void {
    this.setVisible(pv, item.visible);
    if (!item.visible) return;
    const b = item.rect;
    if (
      !pv.bounds ||
      pv.bounds.x !== b.x ||
      pv.bounds.y !== b.y ||
      pv.bounds.width !== b.width ||
      pv.bounds.height !== b.height
    ) {
      pv.bounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      try {
        pv.view.setBounds(pv.bounds);
      } catch {
        /* window tearing down */
      }
    }
  }

  private setVisible(pv: PanelView, visible: boolean): void {
    if (pv.visible === visible) return;
    pv.visible = visible;
    try {
      pv.view.setVisible(visible);
    } catch {
      /* older API / teardown */
    }
  }

  // MARK: - view creation

  private createView(item: PanelSyncItem): PanelView | undefined {
    if (this.disposed) return undefined;
    const isBrowser = item.kind === "browser";
    const view = new WebContentsView({
      webPreferences: isBrowser
        ? {
            partition: BROWSER_PARTITION,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          }
        : {
            preload: this.panelPreload,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
    });

    const pv: PanelView = {
      surfaceId: item.surfaceId,
      kind: item.kind,
      view,
      attached: false,
      visible: false,
      bounds: null,
      state: isBrowser ? this.emptyState(item.surfaceId) : null,
      filePath: item.filePath ?? null,
      watcher: null,
      reloadTimer: null,
    };
    this.views.set(item.surfaceId, pv);

    try {
      this.win.contentView.addChildView(view);
      pv.attached = true;
    } catch (err) {
      console.error(`[cmux-win] failed to attach panel view ${item.surfaceId}:`, err);
    }
    // New views start hidden until applyLayout sets their real bounds/visibility.
    try {
      view.setVisible(false);
    } catch {
      /* ignore */
    }

    if (isBrowser) {
      this.initBrowser(pv, item.url ?? "about:blank");
    } else if (item.kind === "markdown") {
      this.initMarkdown(pv);
    } else {
      this.initDiff(pv);
    }
    return pv;
  }

  // MARK: - browser

  private emptyState(surfaceId: string): BrowserSurfaceState {
    return {
      surfaceId,
      url: "",
      title: "",
      canGoBack: false,
      canGoForward: false,
      loading: false,
      favicon: null,
      secure: false,
    };
  }

  private initBrowser(pv: PanelView, url: string): void {
    const wc = pv.view.webContents;

    // target=_blank / window.open → navigate in the same pane (cmux single-tab
    // pane behavior on Windows); never spawn a native Electron window.
    wc.setWindowOpenHandler(({ url: openUrl }) => {
      if (/^https?:\/\//i.test(openUrl) || openUrl.startsWith("about:")) {
        queueMicrotask(() => {
          if (!wc.isDestroyed()) void wc.loadURL(openUrl).catch(() => {});
        });
      }
      return { action: "deny" };
    });

    const push = (): void => this.pushBrowserState(pv);
    wc.on("did-start-loading", push);
    wc.on("did-stop-loading", push);
    wc.on("did-navigate", push);
    wc.on("did-navigate-in-page", push);
    wc.on("page-title-updated", push);
    wc.on("did-finish-load", push);
    wc.on("page-favicon-updated", (_e, favicons) => {
      if (pv.state) pv.state.favicon = favicons[0] ?? null;
      push();
    });

    const target = /^[a-z]+:\/\//i.test(url) || url.startsWith("about:") ? url : `https://${url}`;
    void wc.loadURL(target).catch((err) => {
      console.warn(`[cmux-win] browser loadURL failed (${target}):`, err);
    });
  }

  private pushBrowserState(pv: PanelView): void {
    if (this.disposed || !pv.state) return;
    const wc = pv.view.webContents;
    if (wc.isDestroyed()) return;
    const url = wc.getURL();
    const state: BrowserSurfaceState = {
      surfaceId: pv.surfaceId,
      url,
      title: wc.getTitle(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
      favicon: pv.state.favicon,
      secure: url.startsWith("https:"),
    };
    pv.state = state;
    this.send(Channels.browserState, state);
  }

  navigate(cmd: BrowserNavCommand): void {
    const pv = this.views.get(cmd.surfaceId);
    if (!pv || pv.kind !== "browser") return;
    const wc = pv.view.webContents;
    if (wc.isDestroyed()) return;
    this.lastBrowserSurface = cmd.surfaceId;
    switch (cmd.action) {
      case "back":
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        break;
      case "forward":
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        break;
      case "reload":
        wc.reload();
        break;
      case "stop":
        wc.stop();
        break;
      case "focus":
        wc.focus();
        break;
      case "loadURL": {
        const raw = (cmd.url ?? "").trim();
        if (raw.length === 0) return;
        const target = /^[a-z]+:\/\//i.test(raw) || raw.startsWith("about:") ? raw : `https://${raw}`;
        void wc.loadURL(target).catch(() => {});
        break;
      }
    }
  }

  getState(surfaceId: string): BrowserSurfaceState | null {
    return this.views.get(surfaceId)?.state ?? null;
  }

  has(surfaceId: string): boolean {
    return this.views.has(surfaceId);
  }

  /** The sole live browser surface id, or null when none / ambiguous. */
  singleBrowserSurface(): string | null {
    const browsers = [...this.views.values()].filter((v) => v.kind === "browser");
    return browsers.length === 1 ? browsers[0]!.surfaceId : null;
  }

  /** The webContents id of the active browser view (CDP proxy target), or null. */
  currentBrowserWebContentsId(): number | null {
    const pick = (id: string | null): PanelView | undefined =>
      id ? this.views.get(id) : undefined;
    let pv = pick(this.lastBrowserSurface);
    if (!pv || pv.kind !== "browser" || pv.view.webContents.isDestroyed()) {
      pv = [...this.views.values()].find(
        (v) => v.kind === "browser" && !v.view.webContents.isDestroyed(),
      );
    }
    return pv ? pv.view.webContents.id : null;
  }

  // MARK: - markdown

  private initMarkdown(pv: PanelView): void {
    const wc = pv.view.webContents;
    const htmlPath = join(this.webviewsDir, "markdown.html");
    wc.on("did-finish-load", () => this.renderMarkdown(pv));
    void wc.loadFile(htmlPath).catch((err) => {
      console.warn(`[cmux-win] markdown viewer load failed (${htmlPath}):`, err);
    });
    this.applyNativeTheme();
    if (pv.filePath) this.watchMarkdown(pv);
  }

  private renderMarkdown(pv: PanelView): void {
    if (!pv.filePath) return;
    readFile(pv.filePath, "utf8", (err, md) => {
      if (err || pv.view.webContents.isDestroyed()) return;
      const js = `window.__cmuxRenderMarkdown && window.__cmuxRenderMarkdown(${JSON.stringify(md)});`;
      pv.view.webContents.executeJavaScript(js).catch(() => {});
    });
  }

  private watchMarkdown(pv: PanelView): void {
    if (!pv.filePath || !existsSync(pv.filePath)) return;
    try {
      pv.watcher = watch(pv.filePath, () => {
        if (pv.reloadTimer) clearTimeout(pv.reloadTimer);
        pv.reloadTimer = setTimeout(() => this.renderMarkdown(pv), MARKDOWN_RELOAD_DEBOUNCE_MS);
      });
    } catch (err) {
      console.warn(`[cmux-win] markdown watch failed (${pv.filePath}):`, err);
    }
  }

  // MARK: - diff

  private initDiff(pv: PanelView): void {
    const wc = pv.view.webContents;
    const htmlPath = join(this.webviewsDir, "diff.html");
    wc.on("did-finish-load", () => {
      this.applyDiffTheme(pv);
      this.renderDiff(pv);
    });
    void wc.loadFile(htmlPath).catch((err) => {
      console.warn(`[cmux-win] diff viewer load failed (${htmlPath}):`, err);
    });
    this.applyNativeTheme();
  }

  private renderDiff(pv: PanelView): void {
    const cwd = pv.filePath ?? process.cwd();
    execFile(
      "git",
      ["-C", cwd, "--no-pager", "diff", "--no-color"],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (pv.view.webContents.isDestroyed()) return;
        const diff = err && !stdout ? `# git diff failed\n${String(err.message)}` : stdout;
        const event = { type: "diff.set", diff, title: `git diff · ${cwd}` };
        // Deliver through the reused webviews bridge contract (cmuxAgentBridge).
        this.sendPanelBridge(pv, event);
      },
    );
  }

  private applyDiffTheme(pv: PanelView): void {
    const theme = this.opts.getTheme?.() ?? null;
    const isDark = theme?.appearance.type !== "light";
    const t = theme?.xtermTheme;
    this.sendPanelBridge(pv, {
      type: "app.theme",
      theme: {
        isDark,
        pageBackground: t?.background ?? (isDark ? "#1e1e1e" : "#ffffff"),
        surfaceBackground: t?.background ?? (isDark ? "#181818" : "#f6f8fa"),
        text: t?.foreground ?? (isDark ? "#d4d4d4" : "#1f2328"),
        mutedText: isDark ? "#8b949e" : "#57606a",
        border: isDark ? "#30363d" : "#d0d7de",
        accent: "#3b82f6",
        addition: isDark ? "#2ea04326" : "#e6ffec",
        deletion: isDark ? "#f8514926" : "#ffebe9",
      },
    });
  }

  private applyNativeTheme(): void {
    const theme = this.opts.getTheme?.() ?? null;
    nativeTheme.themeSource = theme?.appearance.type === "light" ? "light" : "dark";
  }

  /** Push a bridge event to a panel view's preload (window.cmuxAgentBridge). */
  private sendPanelBridge(pv: PanelView, event: unknown): void {
    if (pv.view.webContents.isDestroyed()) return;
    try {
      pv.view.webContents.send("panel:bridge-event", event);
    } catch {
      /* teardown */
    }
  }

  // MARK: - lifecycle

  destroy(surfaceId: string): void {
    const pv = this.views.get(surfaceId);
    if (!pv) return;
    this.views.delete(surfaceId);
    if (pv.reloadTimer) clearTimeout(pv.reloadTimer);
    if (pv.watcher) {
      try {
        pv.watcher.close();
      } catch {
        /* ignore */
      }
    }
    try {
      if (pv.attached) this.win.contentView.removeChildView(pv.view);
    } catch {
      /* ignore */
    }
    try {
      const wc = pv.view.webContents as WebContents & { destroy?: () => void };
      if (!wc.isDestroyed()) wc.destroy?.();
    } catch {
      /* ignore */
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const id of [...this.views.keys()]) this.destroy(id);
  }

  private send(channel: string, payload: unknown): void {
    if (this.disposed || this.win.isDestroyed() || this.win.webContents.isDestroyed()) return;
    this.win.webContents.send(channel, payload);
  }
}
