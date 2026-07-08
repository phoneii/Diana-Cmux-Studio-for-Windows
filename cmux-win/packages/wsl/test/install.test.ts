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

  it("produces the ordered install steps (both command names)", () => {
    expect(steps.map((s) => s.description)).toEqual([
      "create the bin directory",
      "copy the Linux CLI bundle from /mnt/c",
      "install the legacy alias name",
      "make the CLI executable",
      "prepend the CLI to PATH in shell rc files (idempotent)",
      "verify the installed CLI",
    ]);
  });

  it("mkdir -p targets $HOME/.cwinmux/bin (install dir keeps the codename)", () => {
    expect(steps[0]!.shell).toBe('mkdir -p "$HOME/.cwinmux/bin"');
  });

  it("single-quotes the source path and copies to the primary `cmux-win` name", () => {
    expect(steps[1]!.shell).toContain(`'/mnt/c/Program Files/cwinmux/cli/cwinmux'`);
    expect(steps[1]!.shell).toContain('"$HOME/.cwinmux/bin/cmux-win"');
  });

  it("installs the legacy `cwinmux` alias from the primary bundle", () => {
    expect(steps[2]!.shell).toBe(
      'cp "$HOME/.cwinmux/bin/cmux-win" "$HOME/.cwinmux/bin/cwinmux"',
    );
  });

  it("chmods +x on both command names", () => {
    expect(steps[3]!.shell).toBe(
      'chmod +x "$HOME/.cwinmux/bin/cmux-win" "$HOME/.cwinmux/bin/cwinmux"',
    );
  });

  it("guards the PATH snippet with the marker and appends to .profile always", () => {
    const rc = steps[4]!.shell;
    expect(rc).toContain(CLI_PATH_MARKER);
    expect(rc).toContain('"$HOME/.profile"');
    expect(rc).toContain('"$HOME/.bashrc"');
    expect(rc).toContain('"$HOME/.zshrc"');
    expect(rc).toContain("grep -qF");
    // .bashrc / .zshrc guarded by -f; .profile always ensured
    expect(rc).toContain('[ "$rc" = "$HOME/.profile" ] || [ -f "$rc" ]');
  });

  it("verifies with --version on the primary name", () => {
    expect(steps[5]!.shell).toBe('"$HOME/.cwinmux/bin/cmux-win" --version');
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
