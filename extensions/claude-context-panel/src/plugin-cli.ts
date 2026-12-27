import { execFile } from "child_process";
import * as os from "os";
import * as path from "path";
import { findExecutable, parseJsonLines } from "./provider-support";

/**
 * Running the Claude Code CLI's plugin commands directly.
 *
 * The plugin editor used to hand these commands to a hidden background
 * terminal and watch the shell-integration event for completion. That broke
 * on profiles without shell integration and left buttons locked for three
 * minutes when a command produced no registry change. Running the CLI as a
 * child process instead gives the exit code and the CLI's own `--json` result
 * directly, so the panel can unlock and report the real error.
 */

export interface PluginCliResult {
  /** True when the command exited 0 and its JSON outcome was not "failed". */
  ok: boolean;
  /** The last JSON object the CLI printed, when it printed one. */
  result: Record<string, unknown> | null;
  /** The CLI's own message, or stderr/stdout when it had no JSON message. */
  message: string;
}

/**
 * Environment variables that mark the process as running inside a Claude Code
 * session. The CLI refuses `--accept-command` inside one of its own sessions,
 * and a plugin's command source inherits these markers unless they are removed.
 */
const SESSION_ENV_KEYS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_CODE_IDE_SERVER_PORT",
  "CLAUDE_CODE_AUTO_CONNECT_IDE",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
];

/** The `claude` executable, found without relying on a GUI app's PATH. */
export function claudeCliPath(): string | null {
  return findExecutable("claude");
}

/**
 * The environment for the child CLI: strip the parent session's markers and
 * put the newest Node bin directory (and `~/.local/bin`) first on PATH.
 *
 * A marketplace command source is a shell script that calls `node`, and a
 * VS Code launched from the Dock may have neither nvm nor `~/.local/bin` on
 * PATH. Adding the resolved Node directory lets command sources run even
 * after an nvm version was uninstalled and the shell's absolute fallback
 * path went stale.
 */
export function pluginCliEnv(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of SESSION_ENV_KEYS) {
    delete env[key];
  }
  const node = findExecutable("node");
  const extra: string[] = [];
  if (node) {
    extra.push(path.dirname(node));
  }
  extra.push(path.join(os.homedir(), ".local", "bin"));
  const current = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  env.PATH = [...new Set([...extra, ...current])].join(path.delimiter);
  return env;
}

/** The `shownCommand` block a command-source refusal carries, when present. */
export function commandSourceAcceptance(
  result: Record<string, unknown> | null,
): { command: string; sha256: string } | null {
  if (!result || result.failureCode !== "command_source_refused") {
    return null;
  }
  const shown = result.shownCommand;
  if (!shown || typeof shown !== "object") {
    return null;
  }
  const command = (shown as Record<string, unknown>).command;
  const sha256 = (shown as Record<string, unknown>).sha256;
  if (
    typeof command === "string" &&
    command.trim() &&
    typeof sha256 === "string" &&
    /^[0-9a-f]{64}$/i.test(sha256)
  ) {
    return { command, sha256 };
  }
  return null;
}

/**
 * Run one `claude plugin ...` command with `--json` and return its result.
 *
 * The CLI prints its machine-readable result as a single JSON line on stdout
 * and a human error on stderr; a failed command still prints both, so the
 * JSON is parsed from either stream before falling back to the raw text.
 */
export function runClaudePlugin(
  args: string[],
  opts: {
    cwd: string;
    bin?: string;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  },
): Promise<PluginCliResult> {
  return new Promise((resolve) => {
    const bin = opts.bin ?? claudeCliPath();
    if (!bin) {
      resolve({
        ok: false,
        result: null,
        message:
          "Could not find the Claude Code CLI (`claude`). Install it or put it on PATH, then try again.",
      });
      return;
    }
    execFile(
      bin,
      [...args, "--json"],
      {
        cwd: opts.cwd,
        env: opts.env ?? pluginCliEnv(),
        encoding: "utf8",
        timeout: opts.timeoutMs ?? 10 * 60 * 1000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? "");
        const err = String(stderr ?? "");
        const result = parseJsonLines(out) ?? parseJsonLines(err);
        const outcome =
          typeof result?.outcome === "string" ? result.outcome : "";
        const ok = !error && outcome !== "failed";
        const timedOut = !!error && (error as NodeJS.ErrnoException & { killed?: boolean }).killed;
        let message = "";
        if (timedOut) {
          message = "The Claude Code CLI did not finish in time.";
        } else if (typeof result?.message === "string" && result.message.trim()) {
          message = result.message.trim();
        } else if (error) {
          const detail = (err || out).trim();
          message = detail || error.message;
        }
        if (!ok && !message) {
          message = "The Claude Code CLI reported a failure.";
        }
        resolve({ ok, result, message });
      },
    );
  });
}
