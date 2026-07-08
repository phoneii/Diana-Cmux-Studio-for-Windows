/**
 * WslService — the main-process owner of WSL2 integration (M4).
 *
 * Wraps @cmux-win/wsl's pure builders/parsers with the actual `wsl.exe`
 * spawning, a TTL cache over distro enumeration (never poll wsl.exe), the
 * shell catalog that drives the "+" / palette shell picker, and the
 * `wsl.list` / `wsl.install-cli` control-socket methods + a renderer IPC for
 * the shell catalog.
 *
 * On Linux (this sandbox / the dev loop) there is no `wsl.exe`: enumeration is
 * powered by `CWINMUX_FAKE_WSL_DISTROS` (JSON array of Distro objects) so the
 * whole UI + control flow is exercisable end-to-end, and a `wsl` surface falls
 * back to posix bash (handled in the shell resolver) with its distro label
 * preserved.
 */
import { execFileSync } from "node:child_process";
import { ipcMain } from "electron";
import {
  buildInstallCliCommand,
  buildInstallSteps,
  buildListDistrosCommand,
  buildStatusCommand,
  decodeWslOutput,
  parseDefaultDistroFromStatus,
  parseDistroList,
  winToWsl,
  type Distro,
} from "@cmux-win/wsl";
import {
  findWindowsPwsh7,
  isWslAvailable,
  resolveBareShellName,
} from "@cmux-win/pty";
import { ok, err, type ControlServer } from "@cmux-win/control-protocol";
import { Channels, type ShellCatalogEntry } from "../../shared/ipc";
import { resolveBundledCliPath } from "../cli-shims";

/** Runs a command and returns its raw stdout buffer (for UTF-16LE decode). */
export type WslExec = (file: string, args: string[]) => Buffer;

const DEFAULT_TTL_MS = 10_000;

const defaultExec: WslExec = (file, args) =>
  execFileSync(file, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });

export class WslService {
  private cache: { distros: Distro[]; at: number } | null = null;

  constructor(
    private readonly exec: WslExec = defaultExec,
    private readonly ttlMs: number = DEFAULT_TTL_MS,
  ) {}

  /** Register the renderer IPC for the shell catalog. */
  registerIpc(): void {
    ipcMain.handle(Channels.shellCatalogGet, () => this.shellCatalog());
    ipcMain.handle(Channels.wslListDistros, () => this.listDistros());
  }

  dispose(): void {
    ipcMain.removeHandler(Channels.shellCatalogGet);
    ipcMain.removeHandler(Channels.wslListDistros);
  }

  /** Distro list, cached with a TTL. `force` bypasses the cache (manual refresh). */
  listDistros(force = false): Distro[] {
    const now = Date.now();
    if (!force && this.cache !== null && now - this.cache.at < this.ttlMs) {
      return this.cache.distros;
    }
    const distros = this.enumerate();
    this.cache = { distros, at: now };
    return distros;
  }

  private enumerate(): Distro[] {
    if (process.platform !== "win32") {
      // Dev loop / sandbox: fake distros drive the catalog end-to-end.
      const raw = process.env.CWINMUX_FAKE_WSL_DISTROS;
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw) as Array<Partial<Distro>>;
        if (!Array.isArray(parsed)) return [];
        return parsed
          .filter((d) => typeof d.name === "string" && d.name.length > 0)
          .map((d) => ({
            name: d.name as string,
            state: d.state === "Running" ? "Running" : "Stopped",
            stateRaw: d.stateRaw ?? (d.state === "Running" ? "Running" : "Stopped"),
            version: typeof d.version === "number" ? d.version : 2,
            isDefault: d.isDefault === true,
          }));
      } catch {
        return [];
      }
    }

    if (!isWslAvailable()) return [];
    try {
      const list = buildListDistrosCommand();
      const distros = parseDistroList(decodeWslOutput(this.exec(list.file, list.args)));
      if (distros.length > 0 && distros.some((d) => d.isDefault)) return distros;
      // No `*` marker (some Windows builds) → recover the default from --status.
      const status = buildStatusCommand();
      const defaultName = parseDefaultDistroFromStatus(
        decodeWslOutput(this.exec(status.file, status.args)),
      );
      return distros.map((d) => ({ ...d, isDefault: d.name === defaultName }));
    } catch (error) {
      console.warn("[cmux-win] wsl enumeration failed:", error);
      return [];
    }
  }

  /** The shell catalog for the picker: native shells + one entry per distro. */
  shellCatalog(): ShellCatalogEntry[] {
    const entries: ShellCatalogEntry[] = [];
    if (process.platform === "win32") {
      entries.push({ id: "native:auto", label: "Default shell", shell: "auto", kind: "native" });
      if (findWindowsPwsh7()) {
        entries.push({ id: "native:pwsh", label: "PowerShell 7", shell: "pwsh", kind: "native" });
      }
      entries.push({ id: "native:powershell", label: "Windows PowerShell", shell: "powershell", kind: "native" });
      entries.push({ id: "native:cmd", label: "Command Prompt", shell: "cmd", kind: "native" });
      if (resolveBareShellName("bash.exe")) {
        entries.push({ id: "native:git-bash", label: "Git Bash", shell: "git-bash", kind: "native" });
      }
    } else {
      entries.push({ id: "native:auto", label: "Shell", shell: "auto", kind: "native" });
    }

    for (const d of this.listDistros()) {
      entries.push({
        id: `wsl:${d.name}`,
        label: `${d.name} (WSL)`,
        shell: "wsl",
        distro: d.name,
        kind: "wsl",
      });
    }
    return entries;
  }

  // ── install-cli ────────────────────────────────────────────────────────

  /**
   * The install-cli command plan for a distro. The Linux CLI bundle
   * (`cmux-win.cjs`) is translated to its `/mnt/c` POSIX path so the install
   * script can copy it from inside the distro.
   */
  installPlan(distro: string): { commands: string[]; sourcePosixPath: string | null } {
    const winCliPath = resolveBundledCliPath();
    const sourcePosixPath =
      winCliPath !== null
        ? process.platform === "win32"
          ? winToWsl(winCliPath)
          : winCliPath // dev loop: already POSIX
        : null;
    if (sourcePosixPath === null) {
      return { commands: [], sourcePosixPath: null };
    }
    const steps = buildInstallSteps({ distro, sourcePosixPath });
    return { commands: steps.map((s) => s.shell), sourcePosixPath };
  }

  private runInstall(distro: string): { output: string } {
    const plan = this.installPlan(distro);
    if (plan.sourcePosixPath === null) {
      throw new Error("bundled CLI not found; cannot install into WSL");
    }
    const cmd = buildInstallCliCommand({ distro, sourcePosixPath: plan.sourcePosixPath });
    const output = decodeWslOutput(this.exec(cmd.file, cmd.args));
    return { output };
  }

  // ── control-socket methods ───────────────────────────────────────────────

  registerSocketMethods(server: ControlServer): void {
    server.register("wsl.list", () => {
      const distros = this.listDistros();
      return ok({
        distros: distros.map((d) => ({
          name: d.name,
          state: d.state,
          state_raw: d.stateRaw,
          version: d.version,
          default: d.isDefault,
        })),
        available: process.platform === "win32" ? isWslAvailable() : distros.length > 0,
      });
    });

    server.register("wsl.install-cli", (params) => {
      const distro = typeof params["distro"] === "string" ? (params["distro"] as string).trim() : "";
      if (distro.length === 0) return err("invalid_params", "Missing distro");
      const dryRun = params["dry_run"] === true;
      const plan = this.installPlan(distro);
      if (plan.sourcePosixPath === null) {
        return err("invalid_state", "Bundled CLI not found; cannot build install plan");
      }
      if (dryRun) {
        return ok({ distro, dry_run: true, source: plan.sourcePosixPath, commands: plan.commands });
      }
      if (process.platform !== "win32") {
        return err("unsupported", "install-cli requires Windows with WSL (dry-run available on this host)");
      }
      try {
        const { output } = this.runInstall(distro);
        return ok({ distro, installed: true, output });
      } catch (error) {
        return err("internal_error", error instanceof Error ? error.message : "install failed");
      }
    });
  }
}
