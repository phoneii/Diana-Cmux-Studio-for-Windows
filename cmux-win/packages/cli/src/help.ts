/**
 * No-socket text: help, welcome, version, per-verb usage (mirrors the
 * upstream no-socket help probes in docs/cli-contract.md:448-593, with the
 * cmux-win name).
 */
export const VERSION = "0.1.0";

export const HELP_TEXT = `cmux-win - control cmux-win via Unix socket

Usage:
  cmux-win [global-options] <command> [options]
  cmux-win open <path-or-url>...

(The legacy command name \`cwinmux\` works as an alias for \`cmux-win\`.)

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
  reorder-workspace          Move a workspace in the sidebar (--index, --before, --after)
  reorder-workspaces         Put workspaces in this order: --order a,b,c (the rest follow)
  list-surfaces              List surfaces in a workspace
  send                       Send text to a terminal surface
  delegate                   Hand work to another Claude or Codex in a new split (picks the account by limits)
  pick-account               Print which Claude account should take new work, and why
  close-surface              Close a pane (e.g. a finished delegate helper)
  switch-account             Move a pane's Claude chat to another account, history kept
  rename-tab                 Name a pane by its topic (default: your own pane)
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

export const WELCOME_TEXT = `Welcome to cmux-win — cmux for Windows.

Quick keys:
  Ctrl+T          New workspace
  Ctrl+D          Split right
  Ctrl+Shift+D    Split down
  Ctrl+B          Toggle Left Sidebar
  Ctrl+Shift+B    Toggle Right Sidebar
  Ctrl+K          Command Palette

CLI:
  cmux-win list-workspaces
  cmux-win send --surface surface:1 "echo hello"
  cmux-win notify --title "Done" --body "Build finished"

Docs: docs/cli-contract.md (cmux-compatible protocol)`;

export function versionText(): string {
  return `cmux-win ${VERSION}`;
}

/** Per-verb usage lines (`cmux-win <verb> --help`, printed without a socket). */
export const USAGE: Record<string, string> = {
  ping: "Usage: cmux-win ping",
  delegate: [
    "Usage: cmux-win delegate --brief <absolute path> [--agent claude|codex] [--account auto|<name>|<id>] [--down] [--cwd <dir>] [--json]",
    "       cmux-win delegate --task <text> [--agent ...] [--account ...] [--down] [--cwd <dir>]",
    "  Splits your pane, starts Claude there on the chosen account (auto = the account whose",
    "  weekly limit resets first and still has room), sends it the brief, accepts the folder-trust prompt.",
    "  --agent codex starts Codex instead (auto = first Codex account); you answer Codex's folder prompt.",
  ].join("\n"),
  "pick-account": "Usage: cmux-win pick-account [--json]",
  "close-surface": "Usage: cmux-win close-surface --surface <id|ref>",
  "switch-account": "Usage: cmux-win switch-account --surface <id|ref> --account <name>",
  "rename-tab": "Usage: cmux-win rename-tab [--surface <id|ref>] <name> | --clear",
  "rename-surface": "Usage: cmux-win rename-tab [--surface <id|ref>] <name> | --clear",
  identify:
    "Usage: cmux-win identify [--workspace <id|ref|index>] [--surface <id|ref|index>] [--window <id|ref|index>] [--no-caller]",
  capabilities: "Usage: cmux-win capabilities",
  "list-workspaces": "Usage: cmux-win list-workspaces [--window <id|ref|index>] [--json]",
  "new-workspace":
    "Usage: cmux-win new-workspace [--title <text>] [--cwd <dir>] [--command <cmd>] [--description <text>] [--env KEY=VALUE ...]",
  "select-workspace": "Usage: cmux-win select-workspace --workspace <id|ref|index>",
  "close-workspace": "Usage: cmux-win close-workspace --workspace <id|ref|index>",
  "reorder-workspace":
    "Usage: cmux-win reorder-workspace [--workspace <id|ref|index> | <id|ref|index>] [--index <n> | --before <id|ref|index> | --after <id|ref|index>] [--window <id|ref|index>] [--dry-run]",
  "reorder-workspaces":
    "Usage: cmux-win reorder-workspaces --order <id|ref|index>,<id|ref|index>,... [--window <id|ref|index>] [--dry-run]",
  "list-surfaces": "Usage: cmux-win list-surfaces [--workspace <id|ref|index>] [--json]",
  send:
    "Usage: cmux-win send [--workspace <id|ref|index>] [--surface <id|ref|index>] [--submit] [--] <text>...\n" +
    "  --submit  send one message and press Enter for it (no separate '\\r'); waits while the owner is typing in that pane",
  notify:
    "Usage: cmux-win notify [--title <text>] [--subtitle <text>] [--body <text>] [--workspace <id|ref|index>] [--surface <id|ref|index>]",
  wsl:
    "Usage: cmux-win wsl list-distros [--json]\n       cmux-win wsl install-cli --distro <name> [--dry-run] [--json]",
  hooks:
    "Usage: cmux-win hooks setup [--agent claude|codex|pi|all] [--dry-run] [--json]\n" +
    "       cmux-win hooks uninstall [--agent claude|codex|pi|all] [--json]\n" +
    "       cmux-win hooks status [--json]",
  browser:
    "Usage: cmux-win browser open <url> [--workspace <id|ref>] [--new-workspace] [--json]\n" +
    "       cmux-win browser navigate <url> [--surface <id|ref>]\n" +
    "       cmux-win browser <back|forward|reload|focus|get-url> [--surface <id|ref>]",
  markdown: "Usage: cmux-win markdown <file>",
  diff: "Usage: cmux-win diff [--cwd <dir>]",
  config:
    "Usage: cmux-win config get <path> [--json]\n" +
    "       cmux-win config set <path> <value>\n" +
    "       cmux-win config remove <path>\n" +
    "       cmux-win config reload\n" +
    "       cmux-win config path",
  settings: "Usage: cmux-win settings [open] [<section>]",
  events:
    "Usage: cmux-win events [--after <seq>] [--category <name> ...] [--name <event> ...]\n" +
    "                      [--limit <n>] [--no-ack] [--no-heartbeat]",
  "reload-config": "Usage: cmux-win reload-config",
  top: "Usage: cmux-win top [--json]",
  layout:
    "Usage: cmux-win layout save <name> [--overwrite] [--description <text>]\n" +
    "       cmux-win layout list [--json]\n" +
    "       cmux-win layout get <name>\n" +
    "       cmux-win layout open <name>\n" +
    "       cmux-win layout delete <name>",
  welcome: "Usage: cmux-win welcome",
  help: "Usage: cmux-win help",
  version: "Usage: cmux-win version",
};
