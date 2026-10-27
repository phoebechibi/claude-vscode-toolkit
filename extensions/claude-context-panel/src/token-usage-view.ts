/**
 * The two surfaces of the token-usage feature: a status-bar brief for today
 * and an editor page with the full history.
 */

import * as vscode from "vscode";
import type { TodayUsage, TokenUsageService } from "./token-usage";

export const TOKEN_USAGE_COMMAND = "claudeContextPanel.openTokenUsage";

const POLL_MS = 30_000;

/**
 * Claude Code's own starburst mark (`TEARDROP_ASTERISK` in its figures).
 * The status-bar API only accepts text and codicons, not an SVG, so the
 * branded glyph is the closest an extension can get to the Claude icon.
 */
const CLAUDE_MARK = "✻";

/** "2026-10-26" → "Oct 26, 2026", without UTC shifting the local day. */
function formatDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export interface Amount {
  value: string;
  unit: string;
  text: string;
}

/** Token units as the reference page uses them: k / M / B / T. */
export function tokenAmount(amount: number): Amount {
  if (!Number.isFinite(amount) || amount < 0) {
    return { value: "--", unit: "", text: "--" };
  }
  const steps: Array<{ factor: number; unit: string }> = [
    { factor: 1e3, unit: "k" },
    { factor: 1e6, unit: "M" },
    { factor: 1e9, unit: "B" },
    { factor: 1e12, unit: "T" },
  ];
  const first = steps[0]!;
  if (amount < first.factor) {
    const text = Math.round(amount).toLocaleString("en-US");
    return { value: text, unit: "", text };
  }
  let index = steps.length - 1;
  while (index > 0 && amount < steps[index]!.factor) {
    index--;
  }
  const round = (v: number) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
  let rounded = round(amount / steps[index]!.factor);
  const next = steps[index + 1];
  if (next && rounded >= 1000) {
    rounded = round(amount / next.factor);
    index++;
  }
  const value = String(rounded);
  const unit = steps[index]!.unit;
  return { value, unit, text: `${value}${unit}` };
}

export function formatCost(cost: number | null): string {
  if (cost === null || !Number.isFinite(cost)) {
    return "—";
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cost >= 100 ? 0 : 2,
    maximumFractionDigits: cost >= 100 ? 0 : 2,
  }).format(cost);
}

function percent(ratio: number): string {
  return `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
}

interface UsageScope {
  /** Workspace root whose Claude project directory the status bar reports. */
  cwd: string | null;
  name: string;
}

/**
 * The status bar follows the folder the user is working in, not the machine.
 * With several roots, the active editor's folder wins; otherwise use the
 * first. No folder open is the only time it falls back to all projects.
 */
function currentScope(): UsageScope {
  const editor = vscode.window.activeTextEditor;
  const folder =
    (editor
      ? vscode.workspace.getWorkspaceFolder(editor.document.uri)
      : undefined) ?? vscode.workspace.workspaceFolders?.[0];
  return folder
    ? { cwd: folder.uri.fsPath, name: folder.name }
    : { cwd: null, name: "All projects" };
}

/**
 * Today's usage at the right end of the status bar. It is a brief, not a
 * dashboard: tokens, cost, and a tooltip with the parts that do not fit.
 */
export class TokenUsageStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly timer: NodeJS.Timeout;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly service: TokenUsageService) {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      90,
    );
    const scope = currentScope();
    this.item.name = `Claude Token Usage (${scope.name})`;
    this.item.command = TOKEN_USAGE_COMMAND;
    this.item.text = `${CLAUDE_MARK} ${
      scope.cwd ? "This project" : "All projects"
    } …`;
    this.item.tooltip = scope.cwd
      ? `Reading ${scope.name} Claude Code transcripts…`
      : "Reading Claude Code transcripts…";
    this.item.show();
    this.subscriptions = [
      service.onDidChange(() => this.paint()),
      service.onDidProgress(() => this.paint()),
      vscode.window.onDidChangeActiveTextEditor(() => this.paint()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.paint()),
    ];
    this.timer = setInterval(() => void this.refresh(), POLL_MS);
  }

  /** Scan immediately, then keep the item current on a slow poll. */
  start(): void {
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    try {
      await this.service.refresh();
    } catch {
      /* the service logs its own failures; the item keeps its last figure */
    }
    this.paint();
  }

  private paint(): void {
    const scope = currentScope();
    const today = scope.cwd
      ? this.service.todayUsageForProject(scope.cwd)
      : this.service.todayUsage();
    const tokens = tokenAmount(today.tokens.total);
    const cost = today.costUsd === null ? "" : ` · ${formatCost(today.costUsd)}`;
    const scanning = this.service.snapshot === null ? " …" : "";
    this.item.name = `Claude Token Usage (${scope.name})`;
    this.item.text = `${CLAUDE_MARK} ${
      scope.cwd ? "This project" : "All projects"
    } ${tokens.text}${cost}${scanning}`;
    this.item.tooltip = this.tooltip(today, scanning !== "", scope);
  }

  private tooltip(
    today: TodayUsage,
    scanning: boolean,
    scope: UsageScope,
  ): vscode.MarkdownString {
    const cell = (label: string, value: string) =>
      `${label.padEnd(11)}${value.padStart(6)}`;
    const rows = [
      [
        "Input",
        tokenAmount(today.tokens.input).text,
        "Requests",
        today.requests.toLocaleString("en-US"),
      ],
      [
        "Output",
        tokenAmount(today.tokens.output).text,
        "Sessions",
        String(today.sessions),
      ],
      [
        "Cache read",
        tokenAmount(today.tokens.cacheRead).text,
        "Models",
        String(today.models),
      ],
      [
        "Cache write",
        tokenAmount(today.tokens.cacheCreation).text,
        "Cache hit",
        percent(today.cacheHitRate),
      ],
    ]
      .map(
        ([left, leftValue, right, rightValue]) =>
          `${cell(left!, leftValue!)}   ${cell(right!, rightValue!)}`,
      )
      .join("\n");

    const md = new vscode.MarkdownString();
    md.appendMarkdown(
      `**${CLAUDE_MARK} Claude Code · ${
        scope.cwd ? "this project" : "all projects"
      }**\n\n`,
    );
    md.appendMarkdown(
      `*${scope.cwd ? scope.name : "All projects"} · ${formatDate(
        today.date,
      )}*\n\n`,
    );
    const cost =
      today.costUsd === null ? "" : ` · **${formatCost(today.costUsd)}**`;
    md.appendMarkdown(
      `**${tokenAmount(today.tokens.total).text} tokens**${cost}\n\n`,
    );
    md.appendMarkdown("```\n" + rows + "\n```\n\n");
    if (today.unpricedModels.length > 0) {
      md.appendMarkdown(
        `Cost excludes ${today.unpricedModels.length} model${
          today.unpricedModels.length === 1 ? "" : "s"
        } without a price.\n\n`,
      );
    }
    if (scanning) {
      md.appendMarkdown("*Scanning transcripts…*\n\n");
    }
    md.appendMarkdown("Click to open Token Usage for all projects.");
    return md;
  }

  dispose(): void {
    clearInterval(this.timer);
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.item.dispose();
  }
}

/**
 * The full history page. A single editor tab is reused so clicking the status
 * bar twice does not stack two copies of the same view.
 */
export class TokenUsagePanel implements vscode.Disposable {
  private static current: TokenUsagePanel | null = null;

  static open(context: vscode.ExtensionContext, service: TokenUsageService): void {
    if (TokenUsagePanel.current) {
      TokenUsagePanel.current.panel.reveal();
      void TokenUsagePanel.current.refresh(true);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "claudeTokenUsage",
      "Token Usage",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    TokenUsagePanel.current = new TokenUsagePanel(context, service, panel);
  }

  static disposeCurrent(): void {
    TokenUsagePanel.current?.dispose();
  }

  private readonly subscription: vscode.Disposable;
  private ready = false;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly service: TokenUsageService,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(context.extensionUri, "media"),
      ],
    };
    this.panel.webview.html = this.renderShell();
    this.panel.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === "ready") {
        this.ready = true;
        this.postSnapshot();
        void this.refresh(false);
      } else if (msg?.type === "refresh") {
        void this.refresh(true);
      }
    });
    this.subscription = service.onDidChange(() => this.postSnapshot());
    this.panel.onDidChangeViewState((event) => {
      if (event.webviewPanel.visible) {
        void this.refresh(false);
      }
    });
    this.panel.onDidDispose(() => {
      if (TokenUsagePanel.current === this) {
        TokenUsagePanel.current = null;
      }
      this.subscription.dispose();
    });
  }

  private async refresh(force: boolean): Promise<void> {
    try {
      await this.service.refresh(force);
    } catch {
      /* service logs */
    }
    this.postSnapshot();
  }

  private postSnapshot(): void {
    if (!this.ready) {
      return;
    }
    const snapshot = this.service.snapshot;
    if (snapshot) {
      void this.panel.webview.postMessage({ type: "snapshot", payload: snapshot });
    } else {
      void this.panel.webview.postMessage({ type: "loading" });
    }
  }

  private renderShell(): string {
    const nonce = nonceOf();
    const webview = this.panel.webview;
    const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(media, "token-usage.css"));
    const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(media, "token-usage.js"));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${cssUri}" />
<title>Token Usage</title>
</head>
<body>
  <div id="app" class="page"><div class="loading">Reading Claude Code transcripts…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }

  dispose(): void {
    if (TokenUsagePanel.current === this) {
      TokenUsagePanel.current = null;
    }
    this.subscription.dispose();
    this.panel.dispose();
  }
}

function nonceOf(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < 32; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}
