import * as vscode from "vscode";
import * as path from "path";
import { resolveCli, runClaude } from "./claude-cli";
import {
  buildCommitSystemPrompt,
  buildCommitUserPrompt,
  cleanCommitMessage,
} from "./commit-prompt";
import { collectChanges } from "./git";
import {
  Notice,
  findInputBox,
  locateRepository,
  settings,
  withProgress,
} from "./shared";

/** One character per reveal tick; a burst is spread over about this many. */
const REVEAL_TICK_MS = 26;
const REVEAL_TICKS_PER_MESSAGE = 45;
/** The command never stays open just for the animation. */
const REVEAL_MAX_WAIT_MS = 2500;
/** The placeholder cycles its ellipsis this fast while the first token is pending. */
const PLACEHOLDER_TICK_MS = 400;

export async function runCommit(output: vscode.OutputChannel): Promise<void> {
  const root = await locateRepository();
  if (!root) {
    throw new Notice("open a workspace folder inside a git repository first.");
  }

  const config = settings();
  const started = Date.now();

  await withProgress("Claude is writing a commit message…", async (token) => {
    const changes = await collectChanges(root, config.scope, config.maxDiffCharacters);
    if (!changes.hasChanges) {
      throw new Notice(
        config.scope === "staged"
          ? "nothing is staged, so there is no message to write. Stage some changes first."
          : "there are no changes to describe in this repository.",
      );
    }

    const cli = await resolveCli(config.cliPath);
    const prompt = buildCommitUserPrompt(
      {
        rootName: path.basename(root),
        branch: changes.branch,
        diff: changes.diff,
        recentSubjects: changes.recentSubjects,
        truncated: changes.truncated,
      },
      {
        style: config.style,
        language: config.language,
        instructions: config.instructions,
        uiLanguage: vscode.env.language,
      },
    );

    output.appendLine(
      `commit: root=${root} branch=${changes.branch} staged=${changes.staged} ` +
        `untracked=${changes.untrackedCount} omitted=${changes.omittedCount} ` +
        `chars=${changes.diff.length} cli=${cli}`,
    );

    const inputBox = await findInputBox(root);
    if (!inputBox) {
      throw new Error("could not find the Source Control message box for this repository.");
    }

    // The box is the progress indicator now that the notification banner is
    // gone; reveal it before the first character so the animation is never
    // wasted on a hidden view, whichever entry point ran the command.
    try {
      await vscode.commands.executeCommand("workbench.view.scm");
    } catch {
      // A missing view is not a reason to lose the message.
    }

    // The message is drawn into the box character by character, the way
    // Copilot does it. A short message can arrive from the CLI in one burst,
    // so writing each delta verbatim would look like a single paste; the
    // reveal is paced instead, and the box fills while the request is running.
    const original = inputBox.value;
    const originalPlaceholder = inputBox.placeholder;
    const compose = (text: string): string =>
      config.keepExisting && original.trim() ? `${text}\n\n${original.trim()}` : text;

    let target = "";
    let shown = 0;
    let revealTimer: NodeJS.Timeout | undefined;
    let waitTicker: NodeJS.Timeout | undefined;
    let resultArrived = false;
    let caughtUp: (() => void) | undefined;
    const waitStarted = Date.now();

    const paint = () => {
      inputBox.value = compose(target.slice(0, shown));
    };
    const reveal = () => {
      revealTimer = undefined;
      const backlog = target.length - shown;
      if (backlog > 0) {
        // While the stream is only a few characters ahead this is one
        // character per tick, which reads as typing. A message that arrives in
        // a single delta (a short one can) is spread over about a second
        // instead of pasted, however long it is.
        const chunk = Math.max(1, Math.ceil(backlog / REVEAL_TICKS_PER_MESSAGE));
        shown = Math.min(target.length, shown + chunk);
        paint();
      }
      if (shown < target.length) {
        revealTimer = setTimeout(reveal, REVEAL_TICK_MS);
      } else if (resultArrived) {
        caughtUp?.();
        caughtUp = undefined;
      }
    };
    const scheduleReveal = () => {
      if (!revealTimer) {
        revealTimer = setTimeout(reveal, REVEAL_TICK_MS);
      }
    };
    const stopReveal = () => {
      if (revealTimer) {
        clearTimeout(revealTimer);
        revealTimer = undefined;
      }
      if (waitTicker) {
        clearInterval(waitTicker);
        waitTicker = undefined;
      }
      caughtUp?.();
      caughtUp = undefined;
      if (originalPlaceholder !== undefined) {
        inputBox.placeholder = originalPlaceholder;
      }
    };
    const waitForReveal = () =>
      new Promise<void>((resolve) => {
        if (shown >= target.length) {
          resolve();
          return;
        }
        caughtUp = resolve;
        scheduleReveal();
        // Never hold the command open for the animation alone.
        setTimeout(() => {
          if (caughtUp) {
            caughtUp = undefined;
            resolve();
          }
        }, REVEAL_MAX_WAIT_MS).unref();
      });

    if (inputBox.placeholder !== undefined) {
      // The first token can take several seconds to arrive. A cycling ellipsis
      // and the elapsed seconds show the wait is progressing instead of looking
      // stuck: until the text starts, this is the only progress feedback.
      const dots = ["", ".", "..", "..."];
      let frame = 0;
      const describeWait = () => {
        const seconds = Math.round((Date.now() - waitStarted) / 1000);
        frame = (frame + 1) % dots.length;
        inputBox.placeholder = `Claude is writing a commit message${dots[frame]} ${seconds}s`;
      };
      describeWait();
      waitTicker = setInterval(describeWait, PLACEHOLDER_TICK_MS);
      waitTicker.unref?.();
    }

    let raw: string;
    try {
      raw = await runClaude({
        cli,
        cwd: root,
        model: config.model,
        systemPrompt: buildCommitSystemPrompt(),
        userPrompt: prompt,
        timeoutMs: config.timeoutSeconds * 1000,
        cancellation: token,
        onTextDelta: (textSoFar) => {
          target = textSoFar;
          scheduleReveal();
        },
      });
    } catch (error) {
      // A half-written message is not a commit message.
      stopReveal();
      inputBox.value = original;
      throw error;
    }

    const message = cleanCommitMessage(raw);
    if (!message) {
      stopReveal();
      inputBox.value = original;
      throw new Error("Claude returned an empty commit message.");
    }

    // Let the reveal catch up with the cleaned text so the box finishes
    // filling visibly instead of snapping to the result.
    resultArrived = true;
    target = message;
    shown = Math.min(shown, target.length);
    await waitForReveal();
    stopReveal();
    inputBox.value = compose(message);

    output.appendLine(`commit: generated in ${Date.now() - started} ms, ${message.length} characters`);
  }, vscode.ProgressLocation.Window);
}
