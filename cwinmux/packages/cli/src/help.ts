/**
 * No-socket text: help, welcome, version, per-verb usage (mirrors the
 * upstream no-socket help probes in docs/cli-contract.md:448-593, with the
 * cwinmux name).
 */
export const VERSION = "0.1.0";

export const HELP_TEXT = `cwinmux - control cwinmux via Unix socket

Usage:
  cwinmux [global-options] <command> [options]
  cwinmux open <path-or-url>...

Global options:
  --socket <path>            Socket override (unix path, \\\\.\\pipe\\<name>, or 127.0.0.1:<port>)
  --password <value>         Socket password (over CMUX_SOCKET_PASSWORD)
  --json                     Machine-readable JSON output where supported
  --id-format <refs|uuids|both>  Handle format in JSON and text output
  --window <id|ref|index>    Route through a specific window where supported

Environment:
  CMUX_SOCKET_PATH           Canonical socket override (CWINMUX_SOCKET_PATH alias)
  CMUX_SOCKET                Deprecated alias; must match CMUX_SOCKET_PATH if both set
  CMUX_SOCKET_PASSWORD       Socket password fallback (CWINMUX_SOCKET_PASSWORD alias)

Commands:
  ping                       Check socket connectivity
  identify                   Print server identity and caller context
  capabilities               Print server capabilities as JSON
  list-workspaces            List workspaces
  new-workspace              Create a workspace
  select-workspace           Select a workspace
  close-workspace            Close a workspace
  list-surfaces              List surfaces in a workspace
  send                       Send text to a terminal surface
  notify                     Send a notification to a workspace/surface
  wsl                        WSL2: list-distros | install-cli (Windows)
  hooks                      Agent hooks: setup | uninstall | status
  browser                    In-app browser: open | navigate | back | forward | reload | get-url | focus
  markdown                   Open a markdown viewer pane for a file
  diff                       Open a diff viewer pane for a repo's git diff
  config                     Get/set cmux.json config by path, or reload
  settings                   Open the Settings window (optional section)
  events                     Stream reconnectable cmux events as NDJSON
  top                        Print per-surface process usage (--json for full)
  layout                     Save/list/open named workspace layouts
  welcome                    Print the welcome screen
  help                       Print this help
  version                    Print version summary`;

export const WELCOME_TEXT = `Welcome to cwinmux — cmux for Windows.

Quick keys:
  Ctrl+T          New workspace
  Ctrl+D          Split right
  Ctrl+Shift+D    Split down
  Ctrl+B          Toggle Left Sidebar
  Ctrl+Shift+B    Toggle Right Sidebar
  Ctrl+K          Command Palette

CLI:
  cwinmux list-workspaces
  cwinmux send --surface surface:1 "echo hello"
  cwinmux notify --title "Done" --body "Build finished"

Docs: docs/cli-contract.md (cmux-compatible protocol)`;

export function versionText(): string {
  return `cwinmux ${VERSION}`;
}

/** Per-verb usage lines (`cwinmux <verb> --help`, printed without a socket). */
export const USAGE: Record<string, string> = {
  ping: "Usage: cwinmux ping",
  identify:
    "Usage: cwinmux identify [--workspace <id|ref|index>] [--surface <id|ref|index>] [--window <id|ref|index>] [--no-caller]",
  capabilities: "Usage: cwinmux capabilities",
  "list-workspaces": "Usage: cwinmux list-workspaces [--window <id|ref|index>] [--json]",
  "new-workspace":
    "Usage: cwinmux new-workspace [--title <text>] [--cwd <dir>] [--command <cmd>] [--description <text>] [--env KEY=VALUE ...]",
  "select-workspace": "Usage: cwinmux select-workspace --workspace <id|ref|index>",
  "close-workspace": "Usage: cwinmux close-workspace --workspace <id|ref|index>",
  "list-surfaces": "Usage: cwinmux list-surfaces [--workspace <id|ref|index>] [--json]",
  send: "Usage: cwinmux send [--workspace <id|ref|index>] [--surface <id|ref|index>] [--] <text>...",
  notify:
    "Usage: cwinmux notify [--title <text>] [--subtitle <text>] [--body <text>] [--workspace <id|ref|index>] [--surface <id|ref|index>]",
  wsl:
    "Usage: cwinmux wsl list-distros [--json]\n       cwinmux wsl install-cli --distro <name> [--dry-run] [--json]",
  hooks:
    "Usage: cwinmux hooks setup [--agent claude|codex|pi|all] [--dry-run] [--json]\n" +
    "       cwinmux hooks uninstall [--agent claude|codex|pi|all] [--json]\n" +
    "       cwinmux hooks status [--json]",
  browser:
    "Usage: cwinmux browser open <url> [--workspace <id|ref>] [--new-workspace] [--json]\n" +
    "       cwinmux browser navigate <url> [--surface <id|ref>]\n" +
    "       cwinmux browser <back|forward|reload|focus|get-url> [--surface <id|ref>]",
  markdown: "Usage: cwinmux markdown <file>",
  diff: "Usage: cwinmux diff [--cwd <dir>]",
  config:
    "Usage: cwinmux config get <path> [--json]\n" +
    "       cwinmux config set <path> <value>\n" +
    "       cwinmux config remove <path>\n" +
    "       cwinmux config reload\n" +
    "       cwinmux config path",
  settings: "Usage: cwinmux settings [open] [<section>]",
  events:
    "Usage: cwinmux events [--after <seq>] [--category <name> ...] [--name <event> ...]\n" +
    "                      [--limit <n>] [--no-ack] [--no-heartbeat]",
  "reload-config": "Usage: cwinmux reload-config",
  top: "Usage: cwinmux top [--json]",
  layout:
    "Usage: cwinmux layout save <name> [--overwrite] [--description <text>]\n" +
    "       cwinmux layout list [--json]\n" +
    "       cwinmux layout get <name>\n" +
    "       cwinmux layout open <name>\n" +
    "       cwinmux layout delete <name>",
  welcome: "Usage: cwinmux welcome",
  help: "Usage: cwinmux help",
  version: "Usage: cwinmux version",
};
