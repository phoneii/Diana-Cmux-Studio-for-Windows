/**
 * Global argument parsing per docs/cli-contract.md:
 * - `--socket`, `--password`, `--window` are global options before the command
 * - `--json` and `--id-format <refs|uuids|both>` are presentation options,
 *   accepted before OR after the command
 * - a bare `--` inside command args ends presentation-option extraction
 *   (forwarded tokens belong to the command payload — the negative probes).
 */
import { CLIError } from "./errors.js";

export type IdFormat = "refs" | "uuids" | "both";

export interface ParsedGlobalArgs {
  readonly socket: string | undefined;
  readonly password: string | undefined;
  readonly window: string | undefined;
  readonly json: boolean;
  readonly idFormat: IdFormat;
  readonly command: string | undefined;
  readonly commandArgs: readonly string[];
  /** `--help` / `-h` before any command. */
  readonly wantsHelp: boolean;
  /** `--version` / `-v` before any command. */
  readonly wantsVersion: boolean;
}

function parseIdFormat(raw: string): IdFormat {
  if (raw === "refs" || raw === "uuids" || raw === "both") return raw;
  throw new CLIError(`Invalid --id-format '${raw}'. Expected refs, uuids, or both.`);
}

/** Parses the global option prefix plus presentation options anywhere. */
export function parseGlobalArgs(argv: readonly string[]): ParsedGlobalArgs {
  let socket: string | undefined;
  let password: string | undefined;
  let window: string | undefined;
  let json = false;
  let idFormat: IdFormat = "refs";
  let command: string | undefined;
  let wantsHelp = false;
  let wantsVersion = false;
  const commandArgs: string[] = [];

  const takeValue = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined) {
      throw new CLIError(`${flag} requires a value`);
    }
    return value;
  };

  let index = 0;
  // Global prefix (before the command).
  while (index < argv.length && command === undefined) {
    const token = argv[index]!;
    switch (token) {
      case "--socket":
        socket = takeValue(token, index);
        index += 2;
        break;
      case "--password":
        password = takeValue(token, index);
        index += 2;
        break;
      case "--window":
        window = takeValue(token, index);
        index += 2;
        break;
      case "--json":
        json = true;
        index += 1;
        break;
      case "--id-format":
        idFormat = parseIdFormat(takeValue(token, index));
        index += 2;
        break;
      case "--help":
      case "-h":
        wantsHelp = true;
        index += 1;
        break;
      case "--version":
      case "-v":
        wantsVersion = true;
        index += 1;
        break;
      default:
        if (token.startsWith("-") && token !== "--") {
          throw new CLIError(`Unknown global option '${token}'`);
        }
        command = token;
        index += 1;
        break;
    }
  }

  // Command args: extract presentation options until a bare `--`.
  let passthrough = false;
  while (index < argv.length) {
    const token = argv[index]!;
    if (!passthrough && token === "--") {
      passthrough = true;
      commandArgs.push(token);
      index += 1;
      continue;
    }
    if (!passthrough && token === "--json") {
      json = true;
      index += 1;
      continue;
    }
    if (!passthrough && token === "--id-format") {
      idFormat = parseIdFormat(takeValue(token, index));
      index += 2;
      continue;
    }
    commandArgs.push(token);
    index += 1;
  }

  return {
    socket,
    password,
    window,
    json,
    idFormat,
    command,
    commandArgs,
    wantsHelp,
    wantsVersion,
  };
}

/**
 * Extracts `--name <value>` from args (first occurrence before a bare `--`),
 * returning the value and the remaining tokens (upstream `parseOption`).
 */
export function parseOption(
  args: readonly string[],
  name: string,
): { value: string | undefined; rest: string[] } {
  const rest: string[] = [];
  let value: string | undefined;
  let index = 0;
  let passthrough = false;
  while (index < args.length) {
    const token = args[index]!;
    if (!passthrough && token === "--") {
      passthrough = true;
      rest.push(token);
      index += 1;
      continue;
    }
    if (!passthrough && value === undefined && token === name) {
      const next = args[index + 1];
      if (next === undefined) {
        throw new CLIError(`${name} requires a value`);
      }
      value = next;
      index += 2;
      continue;
    }
    rest.push(token);
    index += 1;
  }
  return { value, rest };
}

/** Extracts every `--name <value>` occurrence (repeatable options). */
export function parseRepeatedOption(
  args: readonly string[],
  name: string,
): { values: string[]; rest: string[] } {
  const values: string[] = [];
  let rest = [...args];
  while (true) {
    const { value, rest: next } = parseOption(rest, name);
    if (value === undefined) break;
    values.push(value);
    rest = next;
  }
  return { values, rest };
}

/** Whether a bare flag is present before a `--` separator; removes it. */
export function parseFlag(
  args: readonly string[],
  name: string,
): { present: boolean; rest: string[] } {
  const rest: string[] = [];
  let present = false;
  let passthrough = false;
  for (const token of args) {
    if (!passthrough && token === "--") {
      passthrough = true;
      rest.push(token);
      continue;
    }
    if (!passthrough && !present && token === name) {
      present = true;
      continue;
    }
    rest.push(token);
  }
  return { present, rest };
}

/**
 * Unescapes text for `send` (upstream `unescapeSendText`): `\n`, `\r`, `\t`,
 * `\e` (ESC), and `\\`.
 */
export function unescapeSendText(raw: string): string {
  let result = "";
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length) {
      const next = raw[index + 1]!;
      switch (next) {
        case "n":
          result += "\n";
          index += 2;
          continue;
        case "r":
          result += "\r";
          index += 2;
          continue;
        case "t":
          result += "\t";
          index += 2;
          continue;
        case "e":
          result += "";
          index += 2;
          continue;
        case "\\":
          result += "\\";
          index += 2;
          continue;
        default:
          break;
      }
    }
    result += char;
    index += 1;
  }
  return result;
}
