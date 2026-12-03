import * as path from "path";
import * as vscode from "vscode";
import {
  ActiveSessionSource,
  LedgerDelta,
  LedgerRow,
  LedgerTotals,
  RowDetail,
  SessionLedger,
  SessionSummary,
  SubagentRun,
  listSessions,
  listSubagents,
  openClaudeTabs,
  pickActiveSession,
  projectDirFor,
  readRowDetail,
} from "./session-ledger";

// A split editor panel showing one session's ledger, modelled on cc-haha's
// trajectory view: one line per event, grouped into turns, with per-response
// tokens and tool results inline and a detail pane for the raw record.
//
// Live like the context-panel's transcript reader: a 1s poll reads only the
// bytes appended to the transcript, and the webview hears about what changed.
//
// Sources form a stack: depth 1 is the workspace session; drilling into a
// Task subagent pushes its transcript (sidechain records included) and the
// toolbar grows a Back entry. No patch of the official chat webview is
// involved anywhere — see the README note on what "Reveal in chat" does.

const VIEW_TYPE = "claudeSessionTrajectory";
const POLL_MS = 1000;
const SESSIONS_REFRESH_MS = 5000;

type OutMsg =
  | {
      type: "sessions";
      list: SessionSummary[];
      currentId: string | null;
      dir: string;
      depth: number;
      parentLabel: string | null;
    }
  | {
      type: "reset";
      rows: LedgerRow[];
      totals: LedgerTotals;
      sessionId?: string;
      truncated: boolean;
      totalRows: number;
      label: string;
      /** Replaces the computed empty-state text when set. */
      note?: string;
    }
  | { type: "delta"; from: number; rows: LedgerRow[]; totals: LedgerTotals }
  | { type: "subagents"; list: SubagentRun[] }
  | { type: "detail"; byteStart: number; byteEnd: number; detail: RowDetail }
  | { type: "error"; message: string };

interface Source {
  file: string;
  /** Toolbar label; the session title or "subagent <id>". */
  label: string;
  /** Session id for the dropdown, only on depth 1. */
  id?: string;
}

interface Live {
  key: string;
  cwd: string;
  panel: vscode.WebviewPanel;
  /** Source stack; depth 1 is the picked session, deeper are subagents. */
  stack: Source[];
  ledger: SessionLedger | null;
  subagents: SubagentRun[];
  timer: ReturnType<typeof setInterval> | null;
  sessionsTimer: ReturnType<typeof setInterval> | null;
  disposed: boolean;
  busy: boolean;
}

const live = new Map<string, Live>();

/** Open (or reveal) the trajectory panel for a workspace folder. */
export function openTrajectoryPanel(
  context: vscode.ExtensionContext,
  log: (msg: string) => void,
  folder: vscode.WorkspaceFolder | undefined,
): void {
  if (!folder) {
    void vscode.window.showInformationMessage(
      "Chat Kit: open a file in the workspace whose Claude Code trajectory you want to see.",
    );
    return;
  }
  const key = folder.uri.fsPath;
  const existing = live.get(key);
  if (existing) {
    // Re-running the command is "show me the session I am looking at": the
    // focused Claude tab may have changed since the panel opened, and the
    // panel holds whatever was active then. A subagent drill-down is left
    // alone — it is a deliberate place the user navigated to.
    void existing.panel.reveal();
    if (existing.stack.length <= 1) {
      void reloadSession(existing, null);
      void postSessions(existing);
    }
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    VIEW_TYPE,
    `Trajectory — ${path.basename(key)}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  const state: Live = {
    key,
    cwd: key,
    panel,
    stack: [],
    ledger: null,
    subagents: [],
    timer: null,
    sessionsTimer: null,
    disposed: false,
    busy: false,
  };
  live.set(key, state);
  panel.onDidDispose(() => {
    state.disposed = true;
    if (state.timer) clearInterval(state.timer);
    if (state.sessionsTimer) clearInterval(state.sessionsTimer);
    live.delete(key);
  });

  const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const media = vscode.Uri.joinPath(context.extensionUri, "media");
  const cssUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "ledger-panel.css"));
  const jsUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "ledger-panel.js"));
  panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${cssUri}" />
<title>Trajectory</title>
</head>
<body>
  <div id="app" class="app"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;

  // Post now and again on `ready`: the script loads from a separate file, so a
  // single immediate postMessage can arrive before its listener is attached.
  panel.webview.onDidReceiveMessage(
    (msg: { type?: string; id?: string; file?: string; label?: string; url?: string; byteStart?: number; byteEnd?: number }) => {
      if (msg?.type === "ready") {
        void postSessions(state);
        void reloadSession(state, null);
      } else if (msg?.type === "pick" && typeof msg.id === "string") {
        void reloadSession(state, msg.id);
      } else if (msg?.type === "refresh") {
        void postSessions(state);
        void reloadSession(state, state.stack[0]?.id ?? null);
      } else if (msg?.type === "back") {
        void backOut(state);
      } else if (msg?.type === "openSubagent" && typeof msg.file === "string") {
        void openSubagent(state, msg.file, typeof msg.label === "string" ? msg.label : "");
      } else if (msg?.type === "reveal") {
        void revealChatTab();
      } else if (msg?.type === "openUrl" && typeof msg.url === "string") {
        void openExternalUrl(msg.url);
      } else if (
        msg?.type === "detail" &&
        typeof msg.byteStart === "number" &&
        typeof msg.byteEnd === "number" &&
        state.stack.length
      ) {
        const start = msg.byteStart;
        const end = msg.byteEnd;
        void readRowDetail(top(state).file, start, end)
          .then((detail) => {
            if (!state.disposed) {
              void state.panel.webview.postMessage({ type: "detail", byteStart: start, byteEnd: end, detail });
            }
          })
          .catch((e) => log(`trajectory detail failed: ${(e as Error).message}`));
      }
    },
  );

  state.timer = setInterval(() => void poll(state), POLL_MS);
  state.sessionsTimer = setInterval(() => void postSessions(state), SESSIONS_REFRESH_MS);
  void postSessions(state);
  void reloadSession(state, null);
  log(`trajectory panel opened for ${key}`);
}

function top(state: Live): Source {
  return state.stack[state.stack.length - 1];
}

/**
 * The Claude session on screen right now, as a session id, plus the note the
 * panel shows when there is none.
 *
 * The official extension's session manager (captured as `globalThis.__ccTplMgr`
 * by the host patch, the same reference Copy Session ID reads) keeps one
 * `sessionPanels` entry per bound Claude tab; the panel's own `visible` flag
 * follows the tab in front. A Claude tab that is in front but not bound — a
 * blank "Claude Code" tab, which only binds once its conversation has a
 * session — answers `null`: opening the newest transcript there would show a
 * different conversation as if it were the one on screen. When the manager
 * was never captured (patch not applied yet), the transcript list decides.
 */
function activeSessionId(sessions: SessionSummary[]): { id: string | null; note?: string } {
  const mgr = (globalThis as { __ccTplMgr?: ActiveSessionSource }).__ccTplMgr;
  const tabs = openClaudeTabs(vscode.window.tabGroups, mgr);
  const active = typeof mgr?.activeSessionId === "string" ? mgr.activeSessionId : null;
  const id = pickActiveSession(sessions, tabs, active);
  if (id && !sessions.some((s) => s.id === id)) {
    // The panel in front names a session, but this workspace holds no
    // transcript for it (opened in another folder).
    return { id, note: "The Claude tab in front belongs to another workspace. Pick a session above." };
  }
  if (id || !sessions.length) return { id };
  if (tabs.visibleIds.length > 1) {
    return { id, note: "Several Claude tabs are visible and none is marked active. Pick a session above." };
  }
  if (tabs.activeIsClaudeTab) {
    return {
      id,
      note: "The Claude tab in front has no session yet. Send it a prompt, then reload.",
    };
  }
  if (tabs.tabCount) {
    return { id, note: "Cannot tell which Claude tab is in front. Pick one in the list above." };
  }
  return { id };
}

/** Switch to a session file (or the session the user is looking at); resets the stack. */
async function reloadSession(state: Live, id: string | null): Promise<void> {
  if (state.disposed) return;
  const sessions = listSessions(state.cwd);
  const picked = id ? { id } : activeSessionId(sessions);
  const wanted = picked.id;
  const pick = wanted ? sessions.find((s) => s.id === wanted) : undefined;
  if (!pick) {
    state.stack = [];
    state.ledger = null;
    state.subagents = [];
    post(state, {
      type: "reset",
      rows: [],
      totals: emptyTotals(),
      truncated: false,
      totalRows: 0,
      label: "",
      note: sessions.length ? picked.note : undefined,
    });
    return;
  }
  state.stack = [{ file: pick.file, label: pick.title, id: pick.id }];
  await loadTop(state);
  state.subagents = listSubagents(pick.file);
  post(state, { type: "subagents", list: state.subagents });
}

async function openSubagent(state: Live, file: string, label: string): Promise<void> {
  if (state.disposed || !state.stack.length) return;
  // The dropdown owns depth 1; subagents always stack on top of it.
  state.stack.push({ file, label: label || `subagent ${path.basename(file, ".jsonl").slice(0, 8)}` });
  await loadTop(state);
  post(state, { type: "subagents", list: [] });
}

async function backOut(state: Live): Promise<void> {
  if (state.disposed || state.stack.length <= 1) return;
  state.stack.pop();
  await loadTop(state);
  if (state.stack.length === 1) {
    state.subagents = listSubagents(top(state).file);
  }
  post(state, { type: "subagents", list: state.stack.length === 1 ? state.subagents : [] });
}

/** Rebuild the reader for the top of the stack and answer a full reset. */
async function loadTop(state: Live): Promise<void> {
  const src = top(state);
  state.ledger = new SessionLedger(src.file, state.stack.length > 1);
  await poll(state, true);
}

/**
 * One reader pass. `force` (re)loads the whole file; otherwise only appended
 * bytes are read. Full resets also fire when the row cap dropped older rows,
 * because the row ordinals the webview holds would shift.
 */
async function poll(state: Live, force = false): Promise<void> {
  if (state.disposed || state.busy || !state.ledger) return;
  state.busy = true;
  try {
    const delta: LedgerDelta | null = force
      ? toResetDelta(await state.ledger.load())
      : await state.ledger.poll();
    if (!delta || state.disposed) return;
    const label = top(state)?.label ?? "";
    if (delta.reset) {
      post(state, {
        type: "reset",
        rows: delta.rows,
        totals: delta.totals,
        sessionId: delta.sessionId,
        truncated: delta.truncated,
        totalRows: delta.rows.length,
        label,
      });
    } else if (delta.rows.length) {
      post(state, { type: "delta", from: delta.from ?? 0, rows: delta.rows, totals: delta.totals });
    }
  } catch (e) {
    post(state, { type: "error", message: (e as Error).message });
  } finally {
    state.busy = false;
  }
}

function toResetDelta(snap: Awaited<ReturnType<SessionLedger["load"]>>): LedgerDelta {
  return {
    reset: true,
    rows: snap.rows,
    totals: snap.totals,
    sessionId: snap.sessionId,
    sizeBytes: snap.sizeBytes,
    truncated: snap.truncated,
  };
}

async function postSessions(state: Live): Promise<void> {
  if (state.disposed) return;
  try {
    const list = state.stack.length ? listSessions(state.cwd) : listSessions(state.cwd);
    post(state, {
      type: "sessions",
      list,
      currentId: state.stack[0]?.id ?? null,
      dir: projectDirFor(state.cwd),
      depth: state.stack.length,
      parentLabel: state.stack.length > 1 ? state.stack[state.stack.length - 2].label : null,
    });
  } catch (e) {
    post(state, { type: "error", message: (e as Error).message });
  }
}

/** Reveal the official Claude Code panel tab in this window, without patching. */
async function revealChatTab(): Promise<void> {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (input && typeof input === "object" && "viewType" in input && (input as { viewType?: unknown }).viewType === "claudeVSCodePanel") {
        // TabGroups.activate is in the runtime API but missing from these
        // typings; call it structurally and degrade to a hint.
        const groups = vscode.window.tabGroups as unknown as {
          activate?: (tab: vscode.Tab) => Thenable<void>;
        };
        if (typeof groups.activate === "function") {
          await groups.activate(tab);
        } else {
          void vscode.window.showInformationMessage("Chat Kit: the Claude Code panel is open in this window's tab bar.");
        }
        return;
      }
    }
  }
  void vscode.window.showInformationMessage("Chat Kit: no Claude Code panel is open in this window.");
}

async function openExternalUrl(url: string): Promise<void> {
  if (/^https?:\/\//i.test(url)) {
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }
}

function post(state: Live, msg: OutMsg): void {
  void state.panel.webview.postMessage(msg);
}

function emptyTotals(): LedgerTotals {
  return {
    calls: 0,
    turns: 0,
    tools: 0,
    toolErrors: 0,
    compactions: 0,
    inTokens: 0,
    outTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };
}
