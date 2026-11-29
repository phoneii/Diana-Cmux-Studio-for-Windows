/**
 * OSC 133 in-band shell integration for cmux-win.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux),
 * MIT License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md.
 * Ported from src/daemon/shell-integration.ts.
 *
 * Emits FinalTerm OSC 133 semantic prompt/command marks in-band from the
 * shell itself, so the host can index command output without parsing a
 * scrollback viewport. Because the marks are emitted by the shell process, the
 * mechanism is WSL-transparent by construction: a bash/zsh running inside a
 * WSL distro emits the exact same escape sequences a Windows Git Bash does.
 *
 * Marks:
 *   A  prompt start
 *   B  prompt end / user input start
 *   C  command start (line submitted)
 *   D;<exit>  command end, carrying the exit status
 *
 * Coverage:
 *   - PowerShell 5.1 / 7+  (powershell.exe, pwsh.exe)
 *   - Bash 4.4+            (Git Bash on Windows, and bash inside WSL)
 *   - zsh 5.x              (ZDOTDIR interception)
 *
 * Explicitly NOT covered:
 *   - cmd.exe              (no prompt hook — OSC 133 is a no-op there)
 *   - fish                 (future roadmap)
 *
 * Marker env vars: cwinmux honors BOTH the native CWINMUX_* names and the
 * cmux-compatible CMUX_* names (drop-in agent compatibility). Setting either
 * CWINMUX_SHELL_INTEGRATION=0 or CMUX_SHELL_INTEGRATION=0 opts a shell out.
 *
 * Kept pure/testable: script CONTENT is produced by pure string builders with
 * no filesystem access; only materializeScripts() touches disk, and it writes
 * into a caller-supplied directory (no hard-coded home path), so tests run on
 * Linux against a temp dir.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Bumped whenever a script's content changes so materializeScripts() knows to
 * overwrite a stale on-disk copy. Starts at 1 for this fresh package (the wmux
 * reference was at v5 in its own history; that lineage does not apply here).
 */
export const INTEGRATION_VERSION = 3;
const VERSION_FILE = ".version";

// -----------------------------------------------------------------------
// PowerShell (pwsh 7+ and Windows PowerShell 5.1) — PSReadLine Enter hook
// for command_start (C); prompt function for D/A/B.
// -----------------------------------------------------------------------
export const PWSH_INIT = `# cwinmux shell integration — OSC 133 semantic markers (v${INTEGRATION_VERSION})
# Emits prompt/command boundaries so cwinmux can index command output without
# parsing a scrollback viewport.

if ($env:CWINMUX_SHELL_INTEGRATION -eq '0' -or $env:CMUX_SHELL_INTEGRATION -eq '0') { return }

# Constrained Language Mode (AppLocker / WDAC) blocks .NET method invocations
# on non-core types. Both the prompt body and the PSReadLine Enter handler
# below call [Console]::Write and [Microsoft.PowerShell.PSConsoleReadLine],
# which would surface as "Exception in custom key handler / method invocation
# is supported only on core types" on every Enter keystroke. Skip the whole
# integration in that case — there is no safe way to emit OSC 133 markers
# without console method access, and a missing semantic marker is far better
# than a per-keystroke error. (Matters most for Windows PowerShell 5.1.)
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { return }

$global:__cwinmux_last_exit = 0

# Stash the user's existing prompt function so we can wrap it instead of
# clobbering any customization (oh-my-posh, Starship, etc.).
if (-not (Get-Variable -Name '__cwinmux_prev_prompt' -Scope Global -ErrorAction SilentlyContinue)) {
    $global:__cwinmux_prev_prompt = (Get-Command prompt -CommandType Function -ErrorAction SilentlyContinue).ScriptBlock
}

function global:prompt {
    # Capture $? and $LASTEXITCODE as the VERY FIRST statements. Any
    # comparison, assignment, or cmdlet call inside this function resets
    # $? to true — so a later 'elseif ($?)' check would always take the
    # success branch and report D;0 even after a failed command. This
    # same trap bites VS Code / Windows Terminal integrations; the fix
    # is to snapshot both variables before doing anything else.
    $__cwinmux_ok = $?
    $__cwinmux_le = $LASTEXITCODE
    $ec = if ($null -ne $__cwinmux_le) { $__cwinmux_le } elseif ($__cwinmux_ok) { 0 } else { 1 }

    $esc = [char]27
    $bel = [char]7

    # OSC 7 current-working-directory hint. Rewrite Windows backslashes to
    # forward slashes and prepend a leading slash before the drive letter so
    # the emitted file:// URL matches cwinmux's parseFileUrl drive-letter rule
    # (file:///C:/Users/x). Without both the path segment fails to parse.
    $cwd7 = $executionContext.SessionState.Path.CurrentLocation.Path -replace '\\\\','/'
    if ($cwd7 -notmatch '^/') { $cwd7 = '/' + $cwd7 }
    $osc7 = "$esc]7;file://$env:COMPUTERNAME$cwd7$bel"

    # D;<exit>  marks end of previous command.
    # A         marks start of the new prompt.
    # 7         reports the cwd so cwinmux's sidebar metadata relocates git/PR/ports.
    $pre = "$esc]133;D;$ec$bel$esc]133;A$bel$osc7"

    $body = if ($global:__cwinmux_prev_prompt) {
        try { & $global:__cwinmux_prev_prompt } catch { "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
    } else {
        "PS $($executionContext.SessionState.Path.CurrentLocation)> "
    }

    # B marks end of prompt / start of user input region.
    $post = "$esc]133;B$bel"

    # Restore $LASTEXITCODE so downstream user tooling sees the value it
    # would have seen without shell integration. The prompt body above
    # may have invoked cmdlets that touched it.
    $global:LASTEXITCODE = $__cwinmux_le

    return $pre + [string]$body + $post
}

# Command_start (C) is emitted when the user submits a line. PSReadLine's
# AcceptLine handler is the cleanest hook; wrap it so custom bindings keep
# working. The script block itself runs on every Enter, so we wrap its body
# in try/catch — registration-time try/catch wouldn't catch runtime errors
# raised inside the handler.
if (Get-Module -ListAvailable -Name PSReadLine) {
    Import-Module PSReadLine -ErrorAction SilentlyContinue
    try {
        Set-PSReadLineKeyHandler -Key Enter -ScriptBlock {
            $before = $null
            $cursor = 0
            $haveState = $false
            try {
                [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$before, [ref]$cursor)
                $haveState = $true
            } catch { }
            try {
                [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
            } catch { return }
            try {
                if (-not $haveState) { return }
                $after = $null
                [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$after, [ref]$cursor)
                # Incomplete input inserts a continuation newline and is still being edited.
                if (-not [string]::Equals($before, $after, [StringComparison]::Ordinal)) { return }
                # ConPTY can leave old prompt cells below the input after resize. Only
                # clear the unused viewport after acceptance; never clear input/history.
                if ($env:OS -eq 'Windows_NT') { [Console]::Write([char]27 + '[J') }
                [Console]::Write([char]27 + ']133;C' + [char]7)
            } catch { } # A failed metadata write must never submit the line twice.
        } -ErrorAction SilentlyContinue
    } catch {
        # Older PSReadLine versions or hosts without Set-PSReadLineKeyHandler.
    }
}
`;

// -----------------------------------------------------------------------
// Bash 4.4+ — PS0 (pre-execution) for C; PROMPT_COMMAND for D/A; PS1 suffix
// emits B. Works for Git Bash on Windows and for bash inside a WSL distro.
// -----------------------------------------------------------------------
export const BASH_INIT = `# cwinmux shell integration — OSC 133 semantic markers (v${INTEGRATION_VERSION})
# shellcheck shell=bash

# Allow users to opt out via env (either the native or cmux-compatible name).
if [ "\${CWINMUX_SHELL_INTEGRATION:-1}" = "0" ] || [ "\${CMUX_SHELL_INTEGRATION:-1}" = "0" ]; then
  return 0 2>/dev/null || exit 0
fi

# Source the user's normal rc files first so we layer on top of their setup.
if [ -r "\$HOME/.bashrc" ] && [ -z "\${__CWINMUX_BASHRC_SOURCED:-}" ]; then
  export __CWINMUX_BASHRC_SOURCED=1
  # shellcheck disable=SC1091
  . "\$HOME/.bashrc"
fi

__cwinmux_last_exit=0

# OSC 7: report \$PWD as a file:// URL so cwinmux's sidebar metadata relocates
# git/PR/ports after a cd. Percent-encode '%' then ' ' (the practical floor —
# parseFileUrl percent-DEcodes, so this round-trips). Uses \$HOSTNAME to avoid a
# per-prompt subprocess; the authority is ignored by the cwd tracker anyway.
__cwinmux_osc7() {
  local __p="\${PWD}"
  __p="\${__p//%/%25}"
  __p="\${__p// /%20}"
  printf '\\033]7;file://%s%s\\a' "\${HOSTNAME:-localhost}" "\$__p"
}

__cwinmux_preexec() {
  printf '\\033]133;C\\a'
}

__cwinmux_precmd() {
  __cwinmux_last_exit=\$?
  printf '\\033]133;D;%d\\a\\033]133;A\\a' "\$__cwinmux_last_exit"
  __cwinmux_osc7
}

# PS0 runs after Enter, before the command executes (bash 4.4+).
PS0='\$(__cwinmux_preexec)'

# PROMPT_COMMAND runs before PS1 is printed — emit D (prev command end) + A (prompt start).
case ";\${PROMPT_COMMAND:-};" in
  *";__cwinmux_precmd;"*) ;;
  *) PROMPT_COMMAND="__cwinmux_precmd\${PROMPT_COMMAND:+;\$PROMPT_COMMAND}" ;;
esac

# Append B (prompt end) to PS1 if not already present.
case "\$PS1" in
  *"133;B"*) ;;
  *) PS1="\${PS1}\\[\\033]133;B\\a\\]" ;;
esac
`;

// -----------------------------------------------------------------------
// zsh 5.x — ZDOTDIR interception.
//
// zsh has no bash-style --rcfile option. Instead, on startup it loads
// $ZDOTDIR (or $HOME when unset) .zshenv → .zprofile → .zshrc → .zlogin. So
// cmux-win launches zsh with ZDOTDIR pointed at its own directory, and the
// stubs there source the user's original zsh files first (their original
// location is passed via CWINMUX_USER_ZDOTDIR / CMUX_USER_ZDOTDIR), then only
// .zshrc adds the OSC 133 hooks. This is the same technique VS Code / iTerm2
// use.
//
// Key safety: to never lose user config, all four stubs source the original
// file, and .zshrc restores ZDOTDIR to the user's value at the end so
// subsequent shell behavior is unchanged.
// -----------------------------------------------------------------------

// Common: delegate to the original ZDOTDIR (HOME when unset). Prefer the
// native CWINMUX_* name, fall back to the cmux-compatible CMUX_* name.
export const ZSH_ENV = `# cwinmux shell integration — zsh .zshenv stub (v${INTEGRATION_VERSION})
__cwinmux_uzd="\${CWINMUX_USER_ZDOTDIR:-\${CMUX_USER_ZDOTDIR:-$HOME}}"
[ -r "$__cwinmux_uzd/.zshenv" ] && source "$__cwinmux_uzd/.zshenv"
`;

export const ZSH_PROFILE = `# cwinmux shell integration — zsh .zprofile stub (v${INTEGRATION_VERSION})
__cwinmux_uzd="\${CWINMUX_USER_ZDOTDIR:-\${CMUX_USER_ZDOTDIR:-$HOME}}"
[ -r "$__cwinmux_uzd/.zprofile" ] && source "$__cwinmux_uzd/.zprofile"
`;

export const ZSH_LOGIN = `# cwinmux shell integration — zsh .zlogin stub (v${INTEGRATION_VERSION})
__cwinmux_uzd="\${CWINMUX_USER_ZDOTDIR:-\${CMUX_USER_ZDOTDIR:-$HOME}}"
[ -r "$__cwinmux_uzd/.zlogin" ] && source "$__cwinmux_uzd/.zlogin"
`;

export const ZSH_RC = `# cwinmux shell integration — OSC 133 semantic markers (zsh, v${INTEGRATION_VERSION})
# Emits prompt/command boundaries so cwinmux can index command output.

__cwinmux_uzd="\${CWINMUX_USER_ZDOTDIR:-\${CMUX_USER_ZDOTDIR:-$HOME}}"

# Load the user's real .zshrc first to preserve alias/PATH/theme (oh-my-zsh, etc.).
[ -r "$__cwinmux_uzd/.zshrc" ] && source "$__cwinmux_uzd/.zshrc"

# Restore ZDOTDIR to the user's value so later subshells/reloads behave normally.
if [ "$__cwinmux_uzd" = "$HOME" ]; then
  unset ZDOTDIR
else
  export ZDOTDIR="$__cwinmux_uzd"
fi

# Opt-out: skip OSC 133 markers if either integration env var is set to 0.
if [ "\${CWINMUX_SHELL_INTEGRATION:-1}" = "0" ] || [ "\${CMUX_SHELL_INTEGRATION:-1}" = "0" ]; then
  return 0 2>/dev/null
fi

# preexec: just before a command runs → C (command start)
__cwinmux_preexec() { printf '\\033]133;C\\a'; }
# OSC 7: report \$PWD as a file:// URL so cwinmux relocates git/PR/ports on cd.
# Percent-encode '%' then ' ' (parseFileUrl percent-decodes → round-trips).
__cwinmux_osc7() {
  local __p="\${PWD}"
  __p="\${__p//%/%25}"
  __p="\${__p// /%20}"
  printf '\\033]7;file://%s%s\\a' "\${HOST:-localhost}" "\$__p"
}
# precmd: just before the prompt is drawn → D;<exit> (prev command end) + A (prompt start) + 7 (cwd)
__cwinmux_precmd() { local __ec=$?; printf '\\033]133;D;%d\\a\\033]133;A\\a' "$__ec"; __cwinmux_osc7; }

autoload -Uz add-zsh-hook 2>/dev/null
if (( \${+functions[add-zsh-hook]} )); then
  add-zsh-hook preexec __cwinmux_preexec
  add-zsh-hook precmd __cwinmux_precmd
else
  typeset -ga preexec_functions precmd_functions
  preexec_functions+=(__cwinmux_preexec)
  precmd_functions+=(__cwinmux_precmd)
fi

# Append B (prompt end / user input start) to PROMPT exactly once.
# Wrap the raw OSC in zsh's %{...%} zero-width guard. Without it zle counts the
# escape bytes as printable prompt width, and zrefresh/resetvideo overruns the
# line buffer during resize sweeps → SIGBUS crash (RCA 2026-07-05).
if [[ "$PROMPT" != *"133;B"* ]]; then
  PROMPT="\${PROMPT}%{"$'\\033]133;B\\a'"%}"
fi
`;

// -----------------------------------------------------------------------
// cmd.exe — explicit no-op.
//
// The legacy Windows command processor has no prompt hook comparable to
// PowerShell's prompt function or bash's PROMPT_COMMAND/PS0, and no facility
// to emit OSC escape sequences around command execution. There is therefore
// no way to install FinalTerm OSC 133 semantic markers in cmd.exe. Callers
// should spawn cmd.exe normally (no injection); classifyShell() returns null
// for it and buildSpawnInjection() returns null. This constant exists only as
// documentation / a placeholder for a materialized reference file.
// -----------------------------------------------------------------------
export const CMD_INIT = `:: cwinmux shell integration — cmd.exe is intentionally NOT integrated (v${INTEGRATION_VERSION})
:: cmd.exe cannot emit OSC 133 semantic prompt/command markers: it has no
:: prompt hook or per-command escape facility. OSC 133 shell integration is a
:: no-op here. cwinmux spawns cmd.exe with no integration injection.
`;

// -----------------------------------------------------------------------
// Installer
// -----------------------------------------------------------------------

/** The integration kinds that have a real OSC 133 implementation. */
export type IntegrationKind = "pwsh" | "bash" | "zsh";

export interface ShellIntegrationPaths {
  /** Dot-sourced .ps1 for pwsh / Windows PowerShell 5.1. */
  pwsh: string;
  /** --rcfile init script for bash (Git Bash + inside WSL). */
  bash: string;
  /** ZDOTDIR directory holding .zshenv/.zprofile/.zlogin/.zshrc for zsh. */
  zshDir: string;
}

/** File name for the dot-sourced pwsh init script. */
export const PWSH_SCRIPT_NAME = "cwinmux-shell-init.ps1";
/** File name for the bash --rcfile init script. */
export const BASH_SCRIPT_NAME = "cwinmux-shell-init.bash";
/** Subdirectory used as ZDOTDIR for zsh. */
export const ZSH_DIR_NAME = "zsh";

/**
 * Compute the shell-integration directory under a base directory (e.g. the
 * cmux-win data dir). Pure — does not touch disk.
 */
export function getShellIntegrationDir(baseDir: string): string {
  return path.join(baseDir, "shell-integration");
}

/**
 * Return the script CONTENT for an integration kind. Pure — no disk access.
 * (zsh's content is spread across four stub files; this returns the .zshrc,
 * which carries the OSC 133 hooks. Use materializeScripts to lay down all
 * four zsh stubs.)
 */
export function scriptForKind(kind: IntegrationKind): string {
  switch (kind) {
    case "pwsh":
      return PWSH_INIT;
    case "bash":
      return BASH_INIT;
    case "zsh":
      return ZSH_RC;
    default: {
      const _never: never = kind;
      return _never;
    }
  }
}

/**
 * Write (or refresh) shell integration scripts into `targetDir` (the
 * shell-integration directory itself, e.g. the result of
 * getShellIntegrationDir). Idempotent: skips disk writes when the on-disk
 * version file matches INTEGRATION_VERSION and all expected files exist.
 * Returns the absolute paths a launcher needs.
 */
export function materializeScripts(targetDir: string): ShellIntegrationPaths {
  const pwshPath = path.join(targetDir, PWSH_SCRIPT_NAME);
  const bashPath = path.join(targetDir, BASH_SCRIPT_NAME);
  const zshDir = path.join(targetDir, ZSH_DIR_NAME);
  const versionPath = path.join(targetDir, VERSION_FILE);

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  let needsWrite = true;
  try {
    if (
      fs.existsSync(versionPath) &&
      fs.existsSync(pwshPath) &&
      fs.existsSync(bashPath) &&
      fs.existsSync(path.join(zshDir, ".zshrc"))
    ) {
      const existing = fs.readFileSync(versionPath, "utf-8").trim();
      if (existing === String(INTEGRATION_VERSION)) {
        needsWrite = false;
      }
    }
  } catch {
    // fall through to rewrite
  }

  if (needsWrite) {
    fs.writeFileSync(pwshPath, PWSH_INIT, { encoding: "utf-8", mode: 0o600 });
    fs.writeFileSync(bashPath, BASH_INIT, { encoding: "utf-8", mode: 0o600 });
    // zsh: write four stubs into the ZDOTDIR dir (delegate to user config +
    // add OSC 133 only in .zshrc).
    if (!fs.existsSync(zshDir)) {
      fs.mkdirSync(zshDir, { recursive: true });
    }
    fs.writeFileSync(path.join(zshDir, ".zshenv"), ZSH_ENV, { encoding: "utf-8", mode: 0o600 });
    fs.writeFileSync(path.join(zshDir, ".zprofile"), ZSH_PROFILE, { encoding: "utf-8", mode: 0o600 });
    fs.writeFileSync(path.join(zshDir, ".zlogin"), ZSH_LOGIN, { encoding: "utf-8", mode: 0o600 });
    fs.writeFileSync(path.join(zshDir, ".zshrc"), ZSH_RC, { encoding: "utf-8", mode: 0o600 });
    fs.writeFileSync(versionPath, String(INTEGRATION_VERSION), { encoding: "utf-8", mode: 0o600 });
  }

  return { pwsh: pwshPath, bash: bashPath, zshDir };
}

/**
 * Classify a shell executable path into one of the integration families.
 * Returns null when no known integration exists (e.g. cmd.exe, fish).
 */
export function classifyShell(shellPath: string): IntegrationKind | null {
  if (!shellPath) return null;
  // Split on BOTH separators so a Windows path (C:\...\bash.exe) classifies
  // correctly even when this runs on a POSIX host (tests, cross-platform
  // detection) — path.basename is separator-specific to the runtime platform.
  const leaf = shellPath.split(/[\\/]/).pop() ?? shellPath;
  // A login shell has argv[0] prefixed with '-' (e.g. '-zsh').
  const base = leaf.toLowerCase().replace(/^-/, "");
  if (base === "powershell.exe" || base === "pwsh.exe" || base === "pwsh") return "pwsh";
  if (base === "bash.exe" || base === "bash") return "bash";
  if (base === "zsh") return "zsh";
  return null;
}

export interface SpawnInjection {
  args: string[];
  env: Record<string, string>;
}

/**
 * Both marker env names set to enabled ('1'): the native CWINMUX_* name and
 * the cmux-compatible CMUX_* name.
 */
function enabledMarkerEnv(): Record<string, string> {
  return { CWINMUX_SHELL_INTEGRATION: "1", CMUX_SHELL_INTEGRATION: "1" };
}

/**
 * Produce the extra spawn args + env vars needed to activate shell integration
 * for a known shell, given the materialized script paths. Returns null for
 * shells with no integration (cmd.exe, etc.) — the caller should spawn the
 * shell normally.
 *
 * Note for zsh: the launcher must also export the user's ORIGINAL ZDOTDIR as
 * CWINMUX_USER_ZDOTDIR (and/or CMUX_USER_ZDOTDIR) before spawning, so the
 * stubs can source the user's real zsh config first.
 */
export function buildSpawnInjection(
  shellPath: string,
  paths: ShellIntegrationPaths,
): SpawnInjection | null {
  const kind = classifyShell(shellPath);
  if (!kind) return null;

  if (kind === "pwsh") {
    // -NoExit keeps the interactive session alive after the init script runs.
    // Dot-source the script so its function definitions persist in the shell.
    return {
      args: ["-NoLogo", "-NoExit", "-Command", `. '${paths.pwsh.replace(/'/g, "''")}'`],
      env: enabledMarkerEnv(),
    };
  }

  if (kind === "zsh") {
    // zsh: point ZDOTDIR at the cmux-win zsh dir so the OSC 133 stubs load.
    // The user's original ZDOTDIR is preserved by the launcher via
    // CWINMUX_USER_ZDOTDIR just before spawn, so the stubs source it first.
    return {
      args: ["-i"],
      env: { ...enabledMarkerEnv(), ZDOTDIR: paths.zshDir },
    };
  }

  // bash: --rcfile swaps the normal .bashrc. Our init script sources the
  // user's real .bashrc internally, so we are additive rather than destructive.
  return {
    args: ["--rcfile", paths.bash, "-i"],
    env: enabledMarkerEnv(),
  };
}

/**
 * Convenience: materialize scripts into `baseDir`'s shell-integration dir and
 * build the spawn injection for `shellPath` in one call. Returns null (and
 * writes nothing) for shells without integration.
 */
export function prepareSpawnInjection(
  shellPath: string,
  baseDir: string,
): SpawnInjection | null {
  if (!classifyShell(shellPath)) return null;
  const paths = materializeScripts(getShellIntegrationDir(baseDir));
  return buildSpawnInjection(shellPath, paths);
}
