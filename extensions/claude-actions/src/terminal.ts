import * as vscode from "vscode";
import { resolveCli, runClaude } from "./claude-cli";
import { resolveLanguage } from "./commit-prompt";
import { ResultDocuments } from "./result";
import { Notice, settings, withProgress } from "./shared";
import { stripAnsi, truncateTail } from "./text";

/** Only the tail matters for an error, and a noisy build can produce megabytes. */
const OUTPUT_LIMIT = 20000;

const SYSTEM_PROMPT = [
  "You analyse terminal commands and their output for a developer.",
  "Answer in Markdown, concisely.",
].join(" ");

export interface LastCommand {
  commandLine: string;
  output: string;
  exitCode: number | undefined;
  running: boolean;
}

/**
 * Shell integration reports every command and streams its output, but only
 * while someone is listening. Keeping the last command per terminal lets the
 * context-menu actions work on what the user just ran.
 */
export class TerminalTracker implements vscode.Disposable {
  private readonly lastByTerminal = new Map<vscode.Terminal, LastCommand>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    this.disposables.push(
      vscode.window.onDidStartTerminalShellExecution((event) => this.onStart(event)),
      vscode.window.onDidEndTerminalShellExecution((event) => this.onEnd(event)),
      vscode.window.onDidCloseTerminal((terminal) => this.lastByTerminal.delete(terminal)),
    );
  }

  last(terminal: vscode.Terminal): LastCommand | undefined {
    return this.lastByTerminal.get(terminal);
  }

  private onStart(event: vscode.TerminalShellExecutionStartEvent): void {
    const record: LastCommand = {
      commandLine: event.execution.commandLine.value,
      output: "",
      exitCode: undefined,
      running: true,
    };
    this.lastByTerminal.set(event.terminal, record);
    void this.collect(event.execution, record);
  }

  private async collect(
    execution: vscode.TerminalShellExecution,
    record: LastCommand,
  ): Promise<void> {
    try {
      for await (const chunk of execution.read()) {
        record.output += chunk;
        if (record.output.length > OUTPUT_LIMIT) {
          record.output = record.output.slice(-OUTPUT_LIMIT);
        }
      }
    } catch {
      // The terminal closed or the stream was cut; keep what arrived.
    }
    record.running = false;
  }

  private onEnd(event: vscode.TerminalShellExecutionEndEvent): void {
    const record = this.lastByTerminal.get(event.terminal);
    if (record && record.commandLine === event.execution.commandLine.value) {
      record.exitCode = event.exitCode;
      record.running = false;
    }
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.lastByTerminal.clear();
  }
}

function terminalFromArgs(args: unknown[]): vscode.Terminal | undefined {
  for (const arg of args) {
    if (!arg || typeof arg !== "object") {
      continue;
    }
    const candidate = arg as Partial<vscode.Terminal>;
    if (
      typeof candidate.name === "string" &&
      "creationOptions" in candidate &&
      "state" in candidate
    ) {
      return candidate as vscode.Terminal;
    }
  }
  return undefined;
}

function buildPrompt(
  mode: "explain" | "fix",
  command: string,
  exitCode: number | undefined,
  text: string,
  truncated: boolean,
  language: string,
): string {
  const lines = [
    mode === "fix"
      ? "A terminal command failed. Explain why and give the corrected command."
      : "Explain this terminal command and its output.",
    "",
    `Command: ${command}`,
    `Exit code: ${exitCode === undefined ? "unknown" : exitCode}`,
    "",
  ];

  if (mode === "fix") {
    lines.push(
      "Reply in Markdown with one short paragraph on the cause, then exactly one fenced code block containing the replacement command.",
      "Do not run anything, do not describe output that is not shown, and do not change unrelated parts of the command.",
    );
  } else {
    lines.push(
      "Cover what the command did, what the output means, and whether anything looks wrong.",
      "Do not restate the output line by line.",
    );
  }

  lines.push(`Write in ${language}.`, "", "Output:", text);
  if (truncated) {
    lines.push("", "(The output was truncated; only the end is shown.)");
  }
  return lines.join("\n");
}

export async function runTerminalAction(
  output: vscode.OutputChannel,
  results: ResultDocuments,
  tracker: TerminalTracker,
  mode: "explain" | "fix",
  ...args: unknown[]
): Promise<void> {
  const terminal = terminalFromArgs(args) ?? vscode.window.activeTerminal;
  if (!terminal) {
    throw new Notice("no active terminal.");
  }
  if (!terminal.shellIntegration) {
    throw new Notice(
      "shell integration is not available in this terminal. Start a new terminal, run the command there, and try again.",
    );
  }

  const last = tracker.last(terminal);
  if (!last) {
    throw new Notice("no command has been recorded in this terminal yet. Run one and try again.");
  }
  if (last.running) {
    throw new Notice("the last command is still running; wait for it to finish.");
  }
  if (mode === "fix" && last.exitCode === 0) {
    throw new Notice("the last command succeeded (exit code 0), so there is nothing to fix.");
  }

  const config = settings();
  const limited = truncateTail(stripAnsi(last.output), config.maxContextCharacters, "output");
  const cli = await resolveCli(config.cliPath);
  const started = Date.now();

  const answer = await withProgress(
    mode === "fix" ? "Claude is looking at the failure…" : "Claude is reading the terminal…",
    (token) =>
      runClaude({
        cli,
        cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(),
        model: config.model,
        systemPrompt: SYSTEM_PROMPT,
        userPrompt: buildPrompt(
          mode,
          last.commandLine,
          last.exitCode,
          limited.text,
          limited.truncated,
          resolveLanguage(config.language, vscode.env.language),
        ),
        timeoutMs: config.timeoutSeconds * 1000,
        cancellation: token,
      }),
  );

  const verb = mode === "fix" ? "Fix" : "Explain";
  await results.show("terminal", `# ${verb} — \`${last.commandLine}\`\n\n${answer.trim()}\n`);
  output.appendLine(`terminal: ${mode} in ${Date.now() - started} ms (exit ${last.exitCode ?? "?"})`);
}
