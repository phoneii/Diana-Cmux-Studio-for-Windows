/**
 * ConfigService — the single owner of `~/.config/cmux/cmux.json`.
 *
 * Supersedes the M3b tolerant reader (`main/config.ts`): it reads the file as
 * JSONC, resolves it to a typed `CmuxWinConfig`, watches the file for external
 * edits (debounced) and live-reloads with a diff (no churn when nothing
 * changed), and is the ONE mutation path for writes — every set/remove goes
 * through the comment-preserving JSONC editor (`@cmux-win/config`) and an atomic
 * rename, then re-reads and re-broadcasts.
 *
 * Writes arrive from three places, all funneled here: the Settings UI (IPC),
 * the control socket (`config.set` / `config.reload`), and the CLI (which sends
 * those socket methods). Reads/side-effects fan out via `onChange` listeners
 * (theme, notifications, shortcuts, tray, global hotkey) plus a renderer push.
 */
import { ipcMain, type BrowserWindow } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  DEFAULT_CONFIG,
  changedSections,
  parseJsonc,
  removeByPath,
  resolveConfig,
  setByPath,
  type CmuxWinConfig,
  type JsonValue,
} from "@cmux-win/config";
import { resolveBindings, type BindingConflict } from "@cmux-win/keybindings";
import { listThemes as listThemeCatalog } from "@cmux-win/ghostty-theme";
import type { ControlServer, JsonObject, ControlCallResult } from "@cmux-win/control-protocol";
import { ok, err } from "@cmux-win/control-protocol";
import { Channels, type ConfigStatePayload, type ConfigWriteResult } from "../../shared/ipc";

const WATCH_DEBOUNCE_MS = 150;

/** A config-reload listener: gets the new resolved config + changed sections. */
export type ConfigChangeListener = (config: CmuxWinConfig, changed: string[]) => void;

/**
 * Resolve the cmux.json path. `CWINMUX_CONFIG_PATH` (absolute file) overrides
 * everything — the e2e points it at a temp file. Otherwise:
 *   win32: %USERPROFILE%\.config\cmux\cmux.json
 *   else:  ~/.config/cmux/cmux.json
 */
export function resolveConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CWINMUX_CONFIG_PATH?.trim();
  if (override) return override;
  const base = process.platform === "win32" ? env.USERPROFILE ?? homedir() : homedir();
  return join(base, ".config", "cmux", "cmux.json");
}

export class ConfigService {
  private readonly path: string;
  private raw: unknown = {};
  private resolved: CmuxWinConfig = DEFAULT_CONFIG;
  private conflicts: BindingConflict[] = [];
  private watcher: FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private readonly listeners = new Set<ConfigChangeListener>();
  /** Absolute path to the ghostty theme catalog (for the settings picker). */
  private themeDir: string | undefined;

  constructor(
    /** M8 multi-window: supplies the current set of main windows to push to. */
    private readonly mainWindows: () => BrowserWindow[],
    options: { themeDir?: string } = {},
  ) {
    this.path = resolveConfigPath();
    this.themeDir = options.themeDir;
    this.load();
    this.startWatching();
    this.registerIpc();
  }

  /** The resolved config in effect. */
  current(): CmuxWinConfig {
    return this.resolved;
  }

  configPath(): string {
    return this.path;
  }

  /** The detected shortcut conflicts for the current bindings. */
  shortcutConflicts(): BindingConflict[] {
    return this.conflicts;
  }

  onChange(listener: ConfigChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // MARK: - read

  private load(): void {
    let raw: unknown = {};
    try {
      if (existsSync(this.path)) {
        raw = parseJsonc(readFileSync(this.path, "utf8"));
      }
    } catch (error) {
      console.warn(`[cmux-win] cmux.json parse failed (${this.path}): ${String(error)}`);
      raw = this.raw; // keep the last good config on a transient bad write
    }
    this.raw = raw;
    this.resolved = resolveConfig(raw);
    this.conflicts = resolveBindings(this.resolved.shortcutBindings).conflicts;
  }

  /** Current raw file text (JSONC), or "{}\n" when the file is absent. */
  private readText(): string {
    try {
      if (existsSync(this.path)) return readFileSync(this.path, "utf8");
    } catch {
      /* fall through */
    }
    return "{}\n";
  }

  // MARK: - watch + reload

  private startWatching(): void {
    const dir = dirname(this.path);
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* best effort */
    }
    try {
      // Watch the directory (not the file): atomic rename-replace swaps the
      // inode, which a file watch would lose. Filter to our filename.
      this.watcher = watch(dir, (_event, filename) => {
        if (filename && filename !== "cmux.json" && !this.path.endsWith(String(filename))) return;
        this.scheduleReload();
      });
    } catch (error) {
      console.warn(`[cmux-win] config watch failed: ${String(error)}`);
    }
  }

  private scheduleReload(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.reload();
    }, WATCH_DEBOUNCE_MS);
    this.debounce.unref?.();
  }

  /** Re-read + diff + notify. Public so `config.reload` can force it. */
  reload(): { changed: string[] } {
    const before = this.resolved;
    this.load();
    const changed = changedSections(before, this.resolved);
    if (changed.length === 0) return { changed: [] };
    for (const listener of [...this.listeners]) {
      try {
        listener(this.resolved, changed);
      } catch (error) {
        console.error(`[cmux-win] config listener failed: ${String(error)}`);
      }
    }
    this.push();
    return { changed };
  }

  // MARK: - write (single mutation path)

  /** Sets a value by path through the JSONC editor + atomic write, then reloads. */
  set(path: string[], value: JsonValue): ConfigWriteResult {
    try {
      const next = setByPath(this.readText(), path, value);
      this.writeAtomic(next);
      this.reload();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Removes a key by path through the JSONC editor + atomic write, then reloads. */
  remove(path: string[]): ConfigWriteResult {
    try {
      const next = removeByPath(this.readText(), path);
      if (next === null) {
        return { ok: false, error: "Refused: unexpected shape or block comment in the way" };
      }
      this.writeAtomic(next);
      this.reload();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private writeAtomic(text: string): void {
    const dir = dirname(this.path);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.cmux.json.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, this.path);
  }

  // MARK: - renderer bridge

  private statePayload(): ConfigStatePayload {
    return {
      configPath: this.path,
      config: this.resolved,
      shortcutConflicts: this.conflicts,
    };
  }

  private push(): void {
    for (const w of this.windows()) {
      if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
        w.webContents.send(Channels.configChanged, this.statePayload());
      }
    }
  }

  /** Extra windows (settings) register here so pushes reach them too. */
  private readonly extraWindows = new Set<BrowserWindow>();
  registerWindow(w: BrowserWindow): void {
    this.extraWindows.add(w);
    w.on("closed", () => this.extraWindows.delete(w));
  }
  private windows(): BrowserWindow[] {
    return [...this.mainWindows(), ...this.extraWindows];
  }

  private registerIpc(): void {
    ipcMain.handle(Channels.configGet, () => this.statePayload());
    ipcMain.handle(Channels.configSet, (_e, path: string[], value: JsonValue) =>
      this.set(path, value),
    );
    ipcMain.handle(Channels.configRemove, (_e, path: string[]) => this.remove(path));
    ipcMain.handle(Channels.configListThemes, () => this.listThemes());
  }

  private listThemes(): Array<{ name: string; type: string; background: string }> {
    if (!this.themeDir) return [];
    try {
      return listThemeCatalog(this.themeDir).map((t) => ({
        name: t.name,
        type: t.type,
        background: t.background,
      }));
    } catch (error) {
      console.warn(`[cmux-win] listThemes failed: ${String(error)}`);
      return [];
    }
  }

  // MARK: - control-socket methods

  /**
   * Registers `config.get`, `config.set`, `config.reload`. Values are JSON
   * (numbers/booleans/strings/objects) parsed from the wire. The path is a
   * dotted string or an array.
   */
  registerSocketMethods(server: ControlServer): void {
    server.register("config.get", (params) => this.socketGet(params));
    server.register("config.set", (params) => this.socketSet(params));
    server.register("config.remove", (params) => this.socketRemove(params));
    server.register("config.reload", () => {
      const { changed } = this.reload();
      return ok({ reloaded: true, changed });
    });
    // v1 compatibility alias (docs/cli-contract.md `reload-config`).
    server.registerV1("reload-config", () => {
      this.reload();
      return "OK";
    });
  }

  private pathParam(params: JsonObject): string[] | undefined {
    const p = params["path"];
    if (typeof p === "string") return p.split(".").map((s) => s.trim()).filter((s) => s.length > 0);
    if (Array.isArray(p) && p.every((s) => typeof s === "string")) return p as string[];
    return undefined;
  }

  private socketGet(params: JsonObject): ControlCallResult {
    const path = this.pathParam(params);
    if (path === undefined) {
      return ok({ config_path: this.path, config: this.resolved as unknown as JsonObject });
    }
    // Read the resolved value by walking the resolved config object.
    let node: unknown = this.resolved;
    for (const seg of path) {
      if (node && typeof node === "object" && !Array.isArray(node) && seg in (node as object)) {
        node = (node as Record<string, unknown>)[seg];
      } else {
        node = undefined;
        break;
      }
    }
    return ok({ path: path.join("."), value: (node ?? null) as JsonValue });
  }

  private socketSet(params: JsonObject): ControlCallResult {
    const path = this.pathParam(params);
    if (path === undefined || path.length === 0) {
      return err("invalid_params", "Missing or invalid path");
    }
    if (!Object.prototype.hasOwnProperty.call(params, "value")) {
      return err("invalid_params", "Missing value");
    }
    const result = this.set(path, params["value"] as JsonValue);
    return result.ok
      ? ok({ path: path.join("."), value: params["value"] as JsonValue, config_path: this.path })
      : err("config_write_failed", result.error ?? "write failed");
  }

  private socketRemove(params: JsonObject): ControlCallResult {
    const path = this.pathParam(params);
    if (path === undefined || path.length === 0) {
      return err("invalid_params", "Missing or invalid path");
    }
    const result = this.remove(path);
    return result.ok
      ? ok({ path: path.join("."), removed: true })
      : err("config_write_failed", result.error ?? "remove failed");
  }

  dispose(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
    try {
      this.watcher?.close();
    } catch {
      /* already closed */
    }
    this.watcher = null;
    this.listeners.clear();
  }
}
