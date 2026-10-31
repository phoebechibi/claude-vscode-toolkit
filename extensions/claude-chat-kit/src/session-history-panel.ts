import * as path from "path";
import * as vscode from "vscode";
import {
  LedgerDelta,
  LedgerRow,
  LedgerTotals,
  SessionLedger,
  SessionSummary,
  listSessions,
  projectDirFor,
  readRowDetail,
} from "./session-ledger";

// A split editor panel showing one session's ledger, modelled on cc-haha's
// trajectory view: one line per event, grouped into turns, with per-response
// tokens and tool results inline and a detail pane for the raw record.
//
// Live like the context-panel's transcript reader: a 1s poll reads only the
// bytes appended to the transcript, and the webview hears about what changed.

const VIEW_TYPE = "claudeSessionHistory";
const POLL_MS = 1000;
const SESSIONS_REFRESH_MS = 5000;

type OutMsg =
  | { type: "sessions"; list: SessionSummary[]; currentId: string | null; dir: string }
  | {
      type: "reset";
      rows: LedgerRow[];
      totals: LedgerTotals;
      sessionId?: string;
      truncated: boolean;
      totalRows: number;
    }
  | { type: "delta"; from: number; rows: LedgerRow[]; totals: LedgerTotals }
  | { type: "detail"; byteStart: number; byteEnd: number; text: string; raw: string }
  | { type: "error"; message: string };

interface Live {
  key: string;
  cwd: string;
  panel: vscode.WebviewPanel;
  file: string | null;
  ledger: SessionLedger | null;
  currentId: string | null;
  timer: ReturnType<typeof setInterval> | null;
  sessionsTimer: ReturnType<typeof setInterval> | null;
  disposed: boolean;
  busy: boolean;
}

const live = new Map<string, Live>();

/** Open (or reveal) the ledger panel for a workspace folder. */
export function openSessionHistory(
  context: vscode.ExtensionContext,
  log: (msg: string) => void,
  folder: vscode.WorkspaceFolder | undefined,
): void {
  if (!folder) {
    void vscode.window.showInformationMessage(
      "Chat Kit: open a file in the workspace whose Claude Code history you want to see.",
    );
    return;
  }
  const key = folder.uri.fsPath;
  const existing = live.get(key);
  if (existing) {
    void existing.panel.reveal();
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    VIEW_TYPE,
    `Session History — ${path.basename(key)}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  const state: Live = {
    key,
    cwd: key,
    panel,
    file: null,
    ledger: null,
    currentId: null,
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
<title>Session History</title>
</head>
<body>
  <div id="app" class="app"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;

  // Post now and again on `ready`: the script loads from a separate file, so a
  // single immediate postMessage can arrive before its listener is attached.
  panel.webview.onDidReceiveMessage(
    (msg: { type?: string; id?: string; byteStart?: number; byteEnd?: number }) => {
      if (msg?.type === "ready") {
        void postSessions(state);
        void reloadSession(state, null);
      } else if (msg?.type === "pick" && typeof msg.id === "string") {
        void reloadSession(state, msg.id);
      } else if (msg?.type === "refresh") {
        void postSessions(state);
        void reloadSession(state, state.currentId);
      } else if (
        msg?.type === "detail" &&
        typeof msg.byteStart === "number" &&
        typeof msg.byteEnd === "number" &&
        state.file
      ) {
        const start = msg.byteStart;
        const end = msg.byteEnd;
        void readRowDetail(state.file, start, end)
          .then((detail) => {
            if (!state.disposed) {
              void state.panel.webview.postMessage({
                type: "detail",
                byteStart: start,
                byteEnd: end,
                text: detail.text,
                raw: detail.raw,
              });
            }
          })
          .catch((e) => log(`session history detail failed: ${(e as Error).message}`));
      }
    },
  );

  state.timer = setInterval(() => void poll(state), POLL_MS);
  state.sessionsTimer = setInterval(() => void postSessions(state), SESSIONS_REFRESH_MS);
  void postSessions(state);
  void reloadSession(state, null);
  log(`session history opened for ${key}`);
}

/** Switch the panel to a session file (or the newest when id is null). */
async function reloadSession(state: Live, id: string | null): Promise<void> {
  if (state.disposed) return;
  const sessions = listSessions(state.cwd);
  const pick = id ? sessions.find((s) => s.id === id) : sessions[0];
  if (!pick) {
    state.file = null;
    state.ledger = null;
    state.currentId = null;
    post(state, { type: "reset", rows: [], totals: emptyTotals(), truncated: false, totalRows: 0 });
    return;
  }
  state.file = pick.file;
  state.currentId = pick.id;
  state.ledger = new SessionLedger(pick.file);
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
    if (delta.reset) {
      post(state, {
        type: "reset",
        rows: delta.rows,
        totals: delta.totals,
        sessionId: delta.sessionId,
        truncated: delta.truncated,
        totalRows: delta.rows.length,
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
    const list = listSessions(state.cwd);
    post(state, {
      type: "sessions",
      list,
      currentId: state.currentId,
      dir: projectDirFor(state.cwd),
    });
  } catch (e) {
    post(state, { type: "error", message: (e as Error).message });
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
