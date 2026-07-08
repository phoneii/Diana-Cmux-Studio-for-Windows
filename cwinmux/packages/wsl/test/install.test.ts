import { describe, expect, it } from "vitest";
import {
  CLI_PATH_MARKER,
  buildInstallCliCommand,
  buildInstallScript,
  buildInstallSteps,
} from "../src/install.js";

const opts = { distro: "Ubuntu", sourcePosixPath: "/mnt/c/Program Files/cwinmux/cli/cwinmux" };

describe("buildInstallSteps", () => {
  const steps = buildInstallSteps(opts);

  it("produces the ordered install steps", () => {
    expect(steps.map((s) => s.description)).toEqual([
      "create the bin directory",
      "copy the Linux CLI bundle from /mnt/c",
      "make the CLI executable",
      "prepend the CLI to PATH in shell rc files (idempotent)",
      "verify the installed CLI",
    ]);
  });

  it("mkdir -p targets $HOME/.cwinmux/bin", () => {
    expect(steps[0]!.shell).toBe('mkdir -p "$HOME/.cwinmux/bin"');
  });

  it("single-quotes the source path (with the embedded space)", () => {
    expect(steps[1]!.shell).toContain(`'/mnt/c/Program Files/cwinmux/cli/cwinmux'`);
    expect(steps[1]!.shell).toContain('"$HOME/.cwinmux/bin/cwinmux"');
  });

  it("chmods +x", () => {
    expect(steps[2]!.shell).toBe('chmod +x "$HOME/.cwinmux/bin/cwinmux"');
  });

  it("guards the PATH snippet with the marker and appends to .profile always", () => {
    const rc = steps[3]!.shell;
    expect(rc).toContain(CLI_PATH_MARKER);
    expect(rc).toContain('"$HOME/.profile"');
    expect(rc).toContain('"$HOME/.bashrc"');
    expect(rc).toContain('"$HOME/.zshrc"');
    expect(rc).toContain("grep -qF");
    // .bashrc / .zshrc guarded by -f; .profile always ensured
    expect(rc).toContain('[ "$rc" = "$HOME/.profile" ] || [ -f "$rc" ]');
  });

  it("verifies with --version", () => {
    expect(steps[4]!.shell).toBe('"$HOME/.cwinmux/bin/cwinmux" --version');
  });

  it("honors a custom binDir", () => {
    const custom = buildInstallSteps({ ...opts, binDir: "/opt/cwinmux" });
    expect(custom[0]!.shell).toBe('mkdir -p "/opt/cwinmux"');
  });
});

describe("buildInstallScript", () => {
  it("joins the steps under `set -e`", () => {
    const script = buildInstallScript(opts);
    expect(script.startsWith("set -e\n")).toBe(true);
    expect(script).toContain("mkdir -p");
    expect(script).toContain("--version");
  });
});

describe("buildInstallCliCommand", () => {
  it("wraps the script in `wsl.exe -d <distro> -- sh -c`", () => {
    const cmd = buildInstallCliCommand(opts);
    expect(cmd.file).toBe("wsl.exe");
    expect(cmd.args.slice(0, 4)).toEqual(["-d", "Ubuntu", "--", "sh"]);
    expect(cmd.args[4]).toBe("-c");
    expect(cmd.args[5]).toContain("set -e");
  });
});
