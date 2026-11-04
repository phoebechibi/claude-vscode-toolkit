import { execFile, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** Mirrors the subset of vscode.CancellationToken this module needs. */
export interface Cancellation {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

export interface GenerateRequest {
  cli: string;
  cwd: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  cancellation?: Cancellation;
  /**
   * When set, the CLI streams and this is called with the full text so far on
   * every text delta. Thinking deltas are not reported.
   */
  onTextDelta?: (textSoFar: string) => void;
}

const MAX_OUTPUT = 2 * 1024 * 1024;

/** A run that keeps streaming is allowed this many times the configured wait. */
const HARD_TIMEOUT_FACTOR = 10;

/** Homebrew, the native installer, and npm global locations, in that order. */
function candidatePaths(): string[] {
  const home = os.homedir();
  return [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(home, ".local", "bin", "claude"),
    path.join(home, ".claude", "local", "claude"),
    path.join(home, ".npm-global", "bin", "claude"),
  ];
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function searchPath(name: string): string | undefined {
  const entries = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of entries) {
    const file = path.join(dir, name);
    if (isExecutable(file)) {
      return file;
    }
  }
  return undefined;
}

let cachedCli: string | undefined;

/** Finds the `claude` executable without relying on the GUI app's short PATH. */
export async function resolveCli(explicit: string): Promise<string> {
  const configured = explicit.trim();
  if (configured) {
    const expanded = configured.startsWith("~/") ? path.join(os.homedir(), configured.slice(2)) : configured;
    if (isExecutable(expanded)) {
      cachedCli = expanded;
      return expanded;
    }
    throw new Error(
      `claudeActions.cliPath points at "${configured}", which is not an executable file.`,
    );
  }

  if (cachedCli && isExecutable(cachedCli)) {
    return cachedCli;
  }

  const onPath = searchPath("claude");
  if (onPath) {
    cachedCli = onPath;
    return onPath;
  }

  for (const candidate of candidatePaths()) {
    if (isExecutable(candidate)) {
      cachedCli = candidate;
      return candidate;
    }
  }

  const fromNvm = findInNvm();
  if (fromNvm) {
    cachedCli = fromNvm;
    return fromNvm;
  }

  const fromShell = await lookupInLoginShell();
  if (fromShell) {
    cachedCli = fromShell;
    return fromShell;
  }

  throw new Error(
    "Could not find the Claude Code CLI. Install it and sign in, or set claudeActions.cliPath to the executable.",
  );
}

/** npm-installed CLIs live under nvm's version directories, not on PATH. */
function findInNvm(): string | undefined {
  const root = path.join(os.homedir(), ".nvm", "versions", "node");
  let versions: string[];
  try {
    versions = fs.readdirSync(root).sort().reverse();
  } catch {
    return undefined;
  }
  for (const version of versions) {
    const candidate = path.join(root, version, "bin", "claude");
    if (isExecutable(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * GUI-launched VS Code inherits a minimal PATH, so a Homebrew or profile-level
 * install can be invisible to it. A *login* shell (not interactive) is enough
 * to read `.zprofile` and `.zshenv`; skipping the interactive rc files keeps
 * this fast on machines where `.zshrc` takes seconds to load.
 */
function lookupInLoginShell(): Promise<string | undefined> {
  const shell = process.env.SHELL || "/bin/zsh";
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-lc", "command -v claude"],
      { encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        const found = stdout
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.startsWith("/") && isExecutable(line))
          .pop();
        resolve(found);
      },
    );
  });
}

/**
 * Strips the variables that would make the child think it is itself running
 * inside a Claude Code session with an IDE attached.
 */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_CODE_IDE_SERVER_PORT",
    "CLAUDE_CODE_AUTO_CONNECT_IDE",
  ]) {
    delete env[key];
  }
  return env;
}

function baseArgs(request: GenerateRequest, safeMode: boolean, streaming: boolean): string[] {
  const args = ["--print"];
  if (streaming) {
    // --verbose is required by the CLI whenever --print meets stream-json.
    args.push(
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
    );
  } else {
    args.push("--output-format", "text");
  }
  args.push(
    "--no-session-persistence",
    // The message is written from the diff alone: no tools, no project
    // instructions, no hooks, no MCP servers, nothing to slow the start-up.
    "--tools",
    "",
  );
  if (safeMode) {
    args.push("--safe-mode");
  }
  if (request.model.trim()) {
    args.push("--model", request.model.trim());
  }
  args.push("--system-prompt", request.systemPrompt);
  return args;
}

interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

function runCli(request: GenerateRequest, safeMode: boolean): Promise<RunResult> {
  const streaming = Boolean(request.onTextDelta);
  return new Promise((resolve, reject) => {
    const child = spawn(request.cli, baseArgs(request, safeMode, streaming), {
      cwd: request.cwd,
      env: childEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let text = "";
    let finalResult = "";
    let pendingLine = "";
    let settled = false;
    let cancelled = false;

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearInterval(watchdog);
      subscription?.dispose();
      fn();
    };

    const kill = () => {
      child.kill("SIGTERM");
      const stubborn = setTimeout(() => child.kill("SIGKILL"), 2000);
      stubborn.unref();
    };

    // The timeout measures silence, not total time. A large diff can take a
    // while to answer, and cutting a stream that is still arriving is the
    // common way a big change used to fail at exactly the configured wait. The
    // hard deadline keeps a process that somehow never stops from running
    // forever.
    let lastActivity = Date.now();
    const hardDeadline = lastActivity + request.timeoutMs * HARD_TIMEOUT_FACTOR;
    const watchdog = setInterval(() => {
      if (settled) {
        return;
      }
      const now = Date.now();
      if (now - lastActivity >= request.timeoutMs) {
        cancelled = true;
        kill();
        const seconds = Math.round(request.timeoutMs / 1000);
        finish(() =>
          reject(
            new Error(
              text
                ? `Claude stopped writing after ${seconds}s without any output. If the change is large, raise claudeActions.timeoutSeconds.`
                : `Claude did not answer within ${seconds}s. If the change is large, raise claudeActions.timeoutSeconds.`,
            ),
          ),
        );
        return;
      }
      if (now >= hardDeadline) {
        cancelled = true;
        kill();
        const minutes = Math.round((request.timeoutMs * HARD_TIMEOUT_FACTOR) / 60000);
        finish(() =>
          reject(new Error(`Claude did not finish within ${minutes} min and was cancelled.`)),
        );
      }
    }, 1000);
    watchdog.unref?.();

    const subscription = request.cancellation?.onCancellationRequested(() => {
      cancelled = true;
      kill();
      finish(() => reject(new Error("Cancelled.")));
    });

    if (request.cancellation?.isCancellationRequested) {
      cancelled = true;
      kill();
      finish(() => reject(new Error("Cancelled.")));
      return;
    }

    const handleEvent = (line: string) => {
      if (!line.trim()) {
        return;
      }
      let event: {
        type?: string;
        result?: unknown;
        event?: { type?: string; delta?: { type?: string; text?: unknown } };
      };
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event.type === "stream_event") {
        const inner = event.event;
        // Thinking deltas are deliberately dropped: the box holds the message.
        if (
          inner?.type === "content_block_delta" &&
          inner.delta?.type === "text_delta" &&
          typeof inner.delta.text === "string" &&
          inner.delta.text.length > 0
        ) {
          text += inner.delta.text;
          lastActivity = Date.now();
          request.onTextDelta?.(text);
        }
      } else if (event.type === "result" && typeof event.result === "string") {
        finalResult = event.result;
      }
    };

    const consume = (chunk: string) => {
      pendingLine += chunk;
      let index = pendingLine.indexOf("\n");
      while (index >= 0) {
        const line = pendingLine.slice(0, index);
        pendingLine = pendingLine.slice(index + 1);
        handleEvent(line);
        index = pendingLine.indexOf("\n");
      }
    };

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (streaming) {
        consume(chunk);
      } else if (stdout.length < MAX_OUTPUT) {
        stdout += chunk;
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < MAX_OUTPUT) {
        stderr += chunk;
      }
    });

    child.on("error", (error) => {
      finish(() => reject(new Error(`Could not start the Claude Code CLI: ${error.message}`)));
    });

    child.on("close", (code) => {
      if (cancelled) {
        return;
      }
      if (streaming) {
        handleEvent(pendingLine);
        pendingLine = "";
        stdout = finalResult || text;
      }
      finish(() => resolve({ stdout, stderr, code }));
    });

    child.stdin?.on("error", () => {
      // The child may exit before reading stdin (bad flags, auth failure);
      // the close handler reports the real error.
    });
    child.stdin?.end(request.userPrompt);
  });
}

export async function runClaude(request: GenerateRequest): Promise<string> {
  let result = await runCli(request, true);

  // Older Claude Code releases do not know --safe-mode; the flag only makes
  // start-up faster and quieter, so dropping it is a safe degradation.
  if (result.code !== 0 && /unknown option.*--safe-mode/i.test(result.stderr)) {
    result = await runCli(request, false);
  }

  // Likewise for the streaming flags: ask again with plain text and deliver
  // the whole answer in one update, so an older CLI still produces a message.
  if (
    result.code !== 0 &&
    request.onTextDelta &&
    /unknown option.*(include-partial-messages|stream-json|--verbose)/i.test(result.stderr)
  ) {
    result = await runCli({ ...request, onTextDelta: undefined }, true);
    if (result.code === 0) {
      request.onTextDelta(result.stdout.trim());
    }
  }

  if (result.code !== 0) {
    const detail = result.stderr.trim().split("\n").slice(-6).join("\n");
    throw new Error(detail || `The Claude Code CLI exited with code ${result.code ?? "unknown"}.`);
  }

  const output = result.stdout.trim();
  if (!output) {
    throw new Error("The Claude Code CLI returned an empty message.");
  }
  return output;
}
