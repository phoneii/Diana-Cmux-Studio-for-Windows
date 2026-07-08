import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  BASH_INIT,
  CMD_INIT,
  INTEGRATION_VERSION,
  PWSH_INIT,
  ZSH_ENV,
  ZSH_RC,
  buildSpawnInjection,
  classifyShell,
  getShellIntegrationDir,
  materializeScripts,
  prepareSpawnInjection,
  scriptForKind,
  type ShellIntegrationPaths,
} from "../src/shell-integration.js";

// Ported/adapted from wmux (openwong2kim)
// src/daemon/__tests__/shellIntegration.test.ts. The reference's
// buildSpawnInjection materialized to a fixed ~/.wmux dir internally; cmux-win
// splits that into a pure materializeScripts(targetDir) + a pure
// buildSpawnInjection(shell, paths), so these tests pass paths explicitly (and
// use temp dirs for the disk-touching path). The runtime suite
// (shellIntegration.runtime.test.ts) is NOT ported here: it depends on
// DaemonSessionManager/PromptEventLog/OscParser, which live outside this
// package's scope (M1 wires them up in @cmux-win/pty consumers).

const tmpDirs: string[] = [];
function mkTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cwinmux-si-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

const FAKE_PATHS: ShellIntegrationPaths = {
  pwsh: "/base/shell-integration/cwinmux-shell-init.ps1",
  bash: "/base/shell-integration/cwinmux-shell-init.bash",
  zshDir: "/base/shell-integration/zsh",
};

describe("classifyShell", () => {
  it("classifies zsh by path/name/login-shell form", () => {
    expect(classifyShell("/bin/zsh")).toBe("zsh");
    expect(classifyShell("zsh")).toBe("zsh");
    expect(classifyShell("-zsh")).toBe("zsh"); // login shell prefixes argv[0] with '-'
  });

  it("keeps the existing shell classifications", () => {
    expect(classifyShell("/bin/bash")).toBe("bash");
    expect(classifyShell("C:\\Program Files\\Git\\bin\\bash.exe")).toBe("bash");
    expect(classifyShell("pwsh")).toBe("pwsh");
    expect(classifyShell("powershell.exe")).toBe("pwsh");
    expect(classifyShell("pwsh.exe")).toBe("pwsh");
    expect(classifyShell("/usr/bin/fish")).toBeNull();
    expect(classifyShell("cmd.exe")).toBeNull();
    expect(classifyShell("")).toBeNull();
  });
});

describe("buildSpawnInjection", () => {
  it("zsh points ZDOTDIR at the cwinmux zsh dir", () => {
    const inj = buildSpawnInjection("/bin/zsh", FAKE_PATHS);
    expect(inj).not.toBeNull();
    // ZDOTDIR interception: must point at the cmux-win dir so OSC 133 stubs load.
    expect(inj?.env.ZDOTDIR).toMatch(/shell-integration[\\/]zsh$/);
    expect(inj?.args).toContain("-i");
  });

  it("pwsh dot-sources the init script with -NoExit", () => {
    const inj = buildSpawnInjection("pwsh.exe", FAKE_PATHS);
    expect(inj?.args).toContain("-NoExit");
    expect(inj?.args.some((a) => a.includes(FAKE_PATHS.pwsh))).toBe(true);
    expect(inj?.args.some((a) => a.startsWith(". '"))).toBe(true);
  });

  it("bash uses --rcfile pointing at the init script", () => {
    const inj = buildSpawnInjection("/bin/bash", FAKE_PATHS);
    expect(inj?.args).toEqual(["--rcfile", FAKE_PATHS.bash, "-i"]);
  });

  it("sets BOTH CWINMUX_* and CMUX_* marker env names for every integrated shell", () => {
    for (const shell of ["pwsh.exe", "/bin/bash", "/bin/zsh"]) {
      const inj = buildSpawnInjection(shell, FAKE_PATHS);
      expect(inj?.env.CWINMUX_SHELL_INTEGRATION).toBe("1");
      expect(inj?.env.CMUX_SHELL_INTEGRATION).toBe("1");
    }
  });

  it("unknown shells get no injection (spawn normally)", () => {
    expect(buildSpawnInjection("/usr/bin/fish", FAKE_PATHS)).toBeNull();
    expect(buildSpawnInjection("cmd.exe", FAKE_PATHS)).toBeNull();
  });

  it("single quotes in the pwsh path are escaped for the dot-source string", () => {
    const inj = buildSpawnInjection("pwsh.exe", {
      ...FAKE_PATHS,
      pwsh: "C:\\it's\\shell-init.ps1",
    });
    const dotSource = inj?.args.find((a) => a.startsWith(". '"));
    expect(dotSource).toBe(". 'C:\\it''s\\shell-init.ps1'");
  });
});

// OSC 133 B marker MUST be wrapped in zsh's %{...%} zero-width guard. Without
// it zle miscounts the 8 escape bytes as printable prompt width → zrefresh /
// resetvideo overruns the line buffer during resize sweeps → SIGBUS crash
// (RCA 2026-07-05).
describe("ZSH_RC — PROMPT B marker width guard", () => {
  it("wraps the 133;B marker inside %{ ... %}", () => {
    expect(ZSH_RC).toMatch(/%\{[^%]*133;B[^%]*%\}/);
  });

  it("still emits the marker despite the guard", () => {
    expect(ZSH_RC).toContain("133;B");
    // The old unguarded form (PROMPT="${PROMPT}"$'...133;B) must be gone.
    expect(ZSH_RC).not.toMatch(/"\$\{PROMPT\}"\$'\\033\]133;B/);
  });
});

describe("script content — cwinmux identifiers, dual markers, OSC 133 marks", () => {
  it("renames user-facing identifiers wmux → cwinmux", () => {
    for (const script of [PWSH_INIT, BASH_INIT, ZSH_RC, ZSH_ENV]) {
      expect(script).not.toMatch(/wmux/i);
      expect(script).toContain("cwinmux");
    }
  });

  it("honors both CWINMUX_* and CMUX_* opt-out env vars in each script", () => {
    for (const script of [PWSH_INIT, BASH_INIT, ZSH_RC]) {
      expect(script).toContain("CWINMUX_SHELL_INTEGRATION");
      expect(script).toContain("CMUX_SHELL_INTEGRATION");
    }
  });

  it("zsh stubs read both CWINMUX_USER_ZDOTDIR and CMUX_USER_ZDOTDIR", () => {
    for (const script of [ZSH_ENV, ZSH_RC]) {
      expect(script).toContain("CWINMUX_USER_ZDOTDIR");
      expect(script).toContain("CMUX_USER_ZDOTDIR");
    }
  });

  it("pwsh snapshots $? / $LASTEXITCODE FIRST and skips Constrained Language Mode", () => {
    // Snapshot must come before any prompt-body work.
    const okIdx = PWSH_INIT.indexOf("$__cwinmux_ok = $?");
    const leIdx = PWSH_INIT.indexOf("$__cwinmux_le = $LASTEXITCODE");
    const bodyIdx = PWSH_INIT.indexOf("__cwinmux_prev_prompt");
    expect(okIdx).toBeGreaterThan(0);
    expect(leIdx).toBeGreaterThan(okIdx);
    expect(PWSH_INIT).toContain("LanguageMode -ne 'FullLanguage'");
    expect(bodyIdx).toBeGreaterThan(0);
  });

  it("bash uses PS0 preexec and sources the user's .bashrc first", () => {
    expect(BASH_INIT).toContain("PS0='$(__cwinmux_preexec)'");
    expect(BASH_INIT).toContain("__CWINMUX_BASHRC_SOURCED");
    expect(BASH_INIT).toContain('. "$HOME/.bashrc"');
  });

  it("each integrated script emits the A/B/C/D OSC 133 marks", () => {
    for (const script of [PWSH_INIT, BASH_INIT, ZSH_RC]) {
      expect(script).toContain("133;A");
      expect(script).toContain("133;B");
      expect(script).toContain("133;C");
      expect(script).toContain("133;D");
    }
  });

  it("each integrated script emits an OSC 7 file:// cwd hint", () => {
    for (const script of [PWSH_INIT, BASH_INIT, ZSH_RC]) {
      expect(script).toContain("]7;file://");
    }
  });

  it("bash/zsh emit OSC 7 from the precmd path and percent-encode PWD", () => {
    for (const script of [BASH_INIT, ZSH_RC]) {
      expect(script).toContain("__cwinmux_osc7");
      expect(script).toMatch(/__cwinmux_precmd\(\)[\s\S]*__cwinmux_osc7/);
      expect(script).toContain("${__p//%/%25}");
      expect(script).toContain("${__p// /%20}");
    }
  });

  it("pwsh emits OSC 7 with a leading-slash drive path (file:///C:/...) form", () => {
    expect(PWSH_INIT).toContain("-replace '\\\\','/'");
    expect(PWSH_INIT).toContain("if ($cwd7 -notmatch '^/') { $cwd7 = '/' + $cwd7 }");
    expect(PWSH_INIT).toContain("]7;file://$env:COMPUTERNAME$cwd7");
  });

  it("OSC 7 lives inside the shared opt-out gate (single env var disables it)", () => {
    for (const script of [BASH_INIT, ZSH_RC]) {
      const gateIdx = script.indexOf("CWINMUX_SHELL_INTEGRATION");
      const osc7Idx = script.indexOf("]7;file://");
      expect(gateIdx).toBeGreaterThan(-1);
      expect(osc7Idx).toBeGreaterThan(gateIdx);
    }
    const pwGate = PWSH_INIT.indexOf("CWINMUX_SHELL_INTEGRATION");
    const pwOsc7 = PWSH_INIT.indexOf("]7;file://");
    expect(pwOsc7).toBeGreaterThan(pwGate);
  });

  it("cmd is an explicit documented no-op", () => {
    expect(CMD_INIT).toMatch(/no-op|NOT integrated/i);
    expect(CMD_INIT).not.toContain("133;");
  });

  it("scriptForKind returns the matching content", () => {
    expect(scriptForKind("pwsh")).toBe(PWSH_INIT);
    expect(scriptForKind("bash")).toBe(BASH_INIT);
    expect(scriptForKind("zsh")).toBe(ZSH_RC);
  });
});

describe("materializeScripts", () => {
  it("writes versioned scripts and returns their paths", () => {
    const base = mkTmp();
    const dir = getShellIntegrationDir(base);
    const paths = materializeScripts(dir);

    expect(fs.existsSync(paths.pwsh)).toBe(true);
    expect(fs.existsSync(paths.bash)).toBe(true);
    expect(fs.existsSync(path.join(paths.zshDir, ".zshenv"))).toBe(true);
    expect(fs.existsSync(path.join(paths.zshDir, ".zprofile"))).toBe(true);
    expect(fs.existsSync(path.join(paths.zshDir, ".zlogin"))).toBe(true);
    expect(fs.existsSync(path.join(paths.zshDir, ".zshrc"))).toBe(true);

    const version = fs.readFileSync(path.join(dir, ".version"), "utf-8").trim();
    expect(version).toBe(String(INTEGRATION_VERSION));
    expect(fs.readFileSync(paths.pwsh, "utf-8")).toBe(PWSH_INIT);
    expect(fs.readFileSync(path.join(paths.zshDir, ".zshrc"), "utf-8")).toBe(ZSH_RC);
  });

  it("is idempotent: skips rewrite when version matches, rewrites when stale", () => {
    const base = mkTmp();
    const dir = getShellIntegrationDir(base);
    const paths = materializeScripts(dir);

    const before = fs.statSync(paths.pwsh).mtimeMs;
    // No version change → no rewrite.
    materializeScripts(dir);
    expect(fs.statSync(paths.pwsh).mtimeMs).toBe(before);

    // Corrupt the version file → forces a rewrite (content restored).
    fs.writeFileSync(path.join(dir, ".version"), "0", "utf-8");
    fs.writeFileSync(paths.pwsh, "stale", "utf-8");
    materializeScripts(dir);
    expect(fs.readFileSync(paths.pwsh, "utf-8")).toBe(PWSH_INIT);
    expect(fs.readFileSync(path.join(dir, ".version"), "utf-8").trim()).toBe(
      String(INTEGRATION_VERSION),
    );
  });
});

describe("prepareSpawnInjection", () => {
  it("materializes into baseDir and returns a usable injection", () => {
    const base = mkTmp();
    const inj = prepareSpawnInjection("/bin/bash", base);
    expect(inj).not.toBeNull();
    const rcfile = inj!.args[inj!.args.indexOf("--rcfile") + 1];
    expect(fs.existsSync(rcfile)).toBe(true);
    expect(fs.readFileSync(rcfile, "utf-8")).toBe(BASH_INIT);
  });

  it("writes nothing and returns null for a non-integrated shell", () => {
    const base = mkTmp();
    expect(prepareSpawnInjection("cmd.exe", base)).toBeNull();
    expect(fs.existsSync(getShellIntegrationDir(base))).toBe(false);
  });
});
