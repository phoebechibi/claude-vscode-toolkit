// Suites for the session ledger (src/session-ledger.ts): the pure projection
// over transcript records, the incremental reader, session listing, and the
// detail reader. The bundle is compiled to test/.artifacts by test/run.sh.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ART = require('./helpers').ART;
const L = require(path.join(ART, 'session-ledger.js'));

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

const rec = (o) => JSON.stringify(o);
const human = (text, ts, extra) =>
  rec({ type: 'user', origin: { kind: 'human' }, timestamp: ts, message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const toolResult = (id, content, ts, isError) =>
  rec({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });

// ---- projection ------------------------------------------------------------

function feed(lines) {
  const st = L.createLedgerState();
  let offset = 0;
  for (const line of lines) {
    const start = offset;
    offset += Buffer.byteLength(line, 'utf8') + 1;
    L.applyRecord(st, JSON.parse(line), start, offset);
  }
  return st;
}

{
  const lines = [
    // preamble: attachments repeat per prompt and must not flood the ledger
    rec({ type: 'attachment', attachment: { type: 'environment' }, rendered: [{ content: 'env one' }], sessionId: 's-1' }),
    rec({ type: 'attachment', attachment: { type: 'environment' }, rendered: [{ content: 'env one' }] }),
    rec({ type: 'queue-operation', operation: 'enqueue' }),
    rec({ type: 'file-history-snapshot', snapshot: {} }),
    // turn 1
    human('first question', '2026-10-01T10:00:00Z'),
    rec({ type: 'user', isMeta: true, timestamp: '2026-10-01T10:00:01Z', message: { content: '<system-reminder>todo reminder</system-reminder>' } }),
    // one response streamed as three records sharing a requestRef
    rec({ type: 'assistant', timestamp: '2026-10-01T10:00:05Z', requestRef: 'r1',
      message: { model: 'glm-5.3', content: [{ type: 'thinking', thinking: 'hmm' }], usage: { input_tokens: 10, output_tokens: 3 } } }),
    rec({ type: 'assistant', timestamp: '2026-10-01T10:00:07Z', requestRef: 'r1',
      message: { model: 'glm-5.3', content: [{ type: 'text', text: 'first ' }], usage: { input_tokens: 10, output_tokens: 20 } } }),
    rec({ type: 'assistant', timestamp: '2026-10-01T10:00:08Z', requestRef: 'r1',
      message: { model: 'glm-5.3', content: [{ type: 'text', text: 'answer' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }],
        usage: { input_tokens: 12, output_tokens: 40 } } }),
    // the call's result arrives as a user record; a failed one follows
    toolResult('t1', 'file body', '2026-10-01T10:00:10Z'),
    rec({ type: 'assistant', timestamp: '2026-10-01T10:00:12Z', requestRef: 'r2',
      message: { model: 'glm-5.3', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm test' } }],
        usage: { input_tokens: 30, output_tokens: 5 } } }),
    toolResult('t2', 'boom', '2026-10-01T10:00:14Z', true),
    // plumbing that must not become a prompt
    rec({ type: 'user', timestamp: '2026-10-01T10:00:15Z', origin: { kind: 'agent' }, message: { content: '<command-name>/compact</command-name><command-args></command-args>' } }),
    rec({ type: 'user', isSidechain: true, origin: { kind: 'human' }, timestamp: '2026-10-01T10:00:16Z', message: { content: [{ type: 'text', text: 'sidechain prompt' }] } }),
    rec({ type: 'assistant', isSidechain: true, timestamp: '2026-10-01T10:00:17Z', message: { content: [{ type: 'text', text: 'sidechain answer' }] } }),
    rec({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-10-01T10:00:18Z' }),
    rec({ type: 'user', isCompactSummary: true, timestamp: '2026-10-01T10:00:19Z', message: { content: 'summary of it all' } }),
    // turn 2: a changed attachment earns an "updated" row
    rec({ type: 'attachment', attachment: { type: 'environment' }, rendered: [{ content: 'env two' }] }),
    human('second question', '2026-10-01T11:00:00Z', { sessionId: 's-1' }),
  ];
  const st = feed(lines);
  const kinds = st.rows.map((r) => r.kind);

  check('attachment preamble yields one context row, repeats dropped', st.rows.filter((r) => r.text === 'Environment').length === 1);
  check('queue and snapshot records skipped', !st.rows.some((r) => r.text.includes('enqueue')));
  check('two prompts make two turns', st.totals.turns === 2);
  check('streamed records merge into one response per requestRef', st.rows.filter((r) => r.kind === 'assistant').length === 2);
  const asst = st.rows.find((r) => r.kind === 'assistant');
  check('merged response keeps full text', asst.text === 'first answer');
  check('merged response takes the last usage, not the first', asst.inTok === 12 && asst.outTok === 40);
  check('merged response duration is last minus first record', asst.durMs === 3000);
  const tools = st.rows.filter((r) => r.kind === 'tool');
  check('tool rows carry name and arg preview', tools.length === 2 && tools[0].toolName === 'Read' && tools[0].text === 'a.ts');
  check('arrived result completes the tool row', tools[0].running === undefined && tools[0].result === 'file body' && tools[0].durMs === 2000);
  check('failed result marks the row and the total', tools[1].error === true && st.totals.toolErrors === 1);
  check('second tool row is complete too', tools[1].running === undefined && tools[1].result === 'boom');
  check('sidechain records skipped', !st.rows.some((r) => r.text === 'sidechain prompt' || r.text === 'sidechain answer'));
  check('meta reminder is context in the same turn', st.rows.some((r) => r.kind === 'context' && r.text.includes('todo reminder') && r.turn === 1));
  check('slash command becomes a context row with the command', st.rows.some((r) => r.kind === 'context' && r.text === '/compact'));
  check('compact boundary is a compact row', st.rows.some((r) => r.kind === 'compact') && st.totals.compactions === 1);
  check('compaction summary record skipped', !st.rows.some((r) => r.text === 'summary of it all'));
  check('changed attachment becomes an updated row', st.rows.some((r) => r.text === 'Environment updated'));
  check('session id captured from records', st.sessionId === 's-1');
  check('token totals sum responses only', st.totals.inTokens === 42 && st.totals.outTokens === 45);
  check('rows project in transcript order', kinds.join(',') === [
    'context', // Environment
    'user', 'context', 'assistant', 'tool', 'assistant', 'tool', 'context', 'compact',
    'context', // Environment updated
    'user',
  ].join(','));

  const snap = L.snapshotOf(st, 1234);
  check('snapshot copies rows and totals', snap.rows.length === st.rows.length && snap.sizeBytes === 1234 && snap.totals !== st.totals);
}

// cap drop marks truncation and counts the drop
{
  const st = L.createLedgerState();
  for (let i = 0; i < L.ROW_CAP + 5; i++) {
    L.applyRecord(st, JSON.parse(human(`p${i}`, '2026-10-01T10:00:00Z')), i * 10, i * 10 + 5);
  }
  check('rows capped at ROW_CAP', st.rows.length === L.ROW_CAP);
  check('drops counted and truncation flagged', st.dropped === 5 && st.truncated === true);
  check('newest rows survive the drop', st.rows[st.rows.length - 1].text === `p${L.ROW_CAP + 4}`);
}

// subagent transcripts: sidechain records are skipped in main sessions but
// kept when the reader is pointed at a subagent file
{
  const side = rec({ type: 'user', isSidechain: true, origin: { kind: 'human' }, timestamp: '2026-10-01T10:00:00Z', message: { content: [{ type: 'text', text: 'the task prompt' }] } });
  const mainSt = feed([side]);
  check('main session skips sidechain records', mainSt.rows.length === 0);
  const subSt = L.createLedgerState(true);
  L.applyRecord(subSt, JSON.parse(side), 0, 10);
  check('subagent reader keeps sidechain records', subSt.rows.length === 1 && subSt.rows[0].text === 'the task prompt');
}

// ---- reader ----------------------------------------------------------------

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ledger-'));
  const prevConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  const projectDir = path.join(root, 'projects', '-Users-someone-project');
  fs.mkdirSync(projectDir, { recursive: true });
  const file = path.join(projectDir, 'aaaaaaaa-0000-0000-0000-000000000001.jsonl');

  fs.writeFileSync(file, [
    rec({ type: 'summary', summary: 'The ledger fixture session' }),
    human('hello', '2026-10-01T10:00:00Z'),
  ].join('\n') + '\n');

  const ledger = new L.SessionLedger(file);
  const snap = await ledger.load();
  // the summary line is metadata for the picker, not a ledger row
  check('load projects the head of the file', snap.rows.length === 1 && snap.rows[0].kind === 'user' && snap.rows[0].text === 'hello');
  check('byte locators land on the record', snap.rows[0].byteStart > 0 && snap.rows[0].byteEnd > snap.rows[0].byteStart);

  // incremental append
  const byteStart = fs.statSync(file).size;
  fs.appendFileSync(file, [
    rec({ type: 'assistant', timestamp: '2026-10-01T10:00:05Z', requestRef: 'r1',
      message: { model: 'm', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 5, output_tokens: 2 } } }),
    rec({ type: 'assistant', timestamp: '2026-10-01T10:00:06Z', requestRef: 'r1',
      message: { model: 'm', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'x' } }] } }),
  ].join('\n') + '\n');
  const delta = await ledger.poll();
  check('poll answers a delta, not a reset', delta && delta.reset === false && delta.from === 1);
  check('delta carries only the new rows', delta.rows.length === 2 && delta.rows[0].text === 'hi');
  check('delta byte locator matches the appended bytes', delta.rows[0].byteStart === byteStart);
  check('poll with no growth is null', (await ledger.poll()) === null);

  // a partial last line is not a record until it completes
  const tailRecord = rec({ type: 'assistant', timestamp: '2026-10-01T11:00:05Z', requestRef: 'r9',
    message: { model: 'm', content: [{ type: 'text', text: 'tail' }], usage: { input_tokens: 7, output_tokens: 1 } } });
  fs.appendFileSync(file, tailRecord.slice(0, 20));
  const partial = await ledger.poll();
  check('partial line produces no rows yet', partial && partial.rows.length === 0);

  // shrink (rewritten file) answers a full reset
  fs.writeFileSync(file, human('rewritten', '2026-10-01T11:00:00Z') + '\n');
  const reset = await ledger.poll();
  check('shrunk file answers a reset', reset && reset.reset === true && reset.rows.length === 1 && reset.rows[0].text === 'rewritten');

  // a tool exchange and a plain response for the detail reader
  fs.appendFileSync(file, [
    rec({ type: 'assistant', timestamp: '2026-10-01T11:00:05Z', requestRef: 'rT',
      message: { model: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't9', name: 'Read', input: { file_path: 'x.ts' } }], usage: { input_tokens: 8, output_tokens: 3 } } }),
    toolResult('t9', 'body of x', '2026-10-01T11:00:06Z'),
    rec({ type: 'assistant', timestamp: '2026-10-01T11:00:07Z', requestRef: 'rA',
      message: { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'tail text' }], usage: { input_tokens: 7, output_tokens: 1 } } }),
  ].join('\n') + '\n');
  const withTool = await ledger.poll();
  check('tool exchange and response append three rows', withTool && !withTool.reset && withTool.rows.length === 3);

  // ---- session listing -----------------------------------------------------
  const older = path.join(projectDir, 'aaaaaaaa-0000-0000-0000-000000000002.jsonl');
  fs.writeFileSync(older, rec({ type: 'summary', summary: 'Older one' }) + '\n' + human('old prompt', '2026-09-01T10:00:00Z') + '\n');
  fs.utimesSync(older, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  const oldest = path.join(projectDir, 'aaaaaaaa-0000-0000-0000-000000000003.jsonl');
  fs.writeFileSync(oldest, human('oldest prompt', '2026-08-01T10:00:00Z') + '\n');
  fs.utimesSync(oldest, new Date(Date.now() - 120000), new Date(Date.now() - 120000));
  let list = L.listSessions('/Users/someone/project');
  check('sessions listed newest first', list.length === 3 && list[0].id.endsWith('0001'));
  check('title from the summary record', list[1].title === 'Older one');
  check('title from the first prompt when no summary', list[2].title === 'oldest prompt');
  check('active sort reads the last timestamped record', list[0].lastTs === Date.parse('2026-10-01T11:00:07Z'), String(list[0].lastTs));

  // A resumed session and a cost tick rewrite the tail: the file mtime is
  // today but the conversation itself stopped in May, so it must not sort
  // above the session that is actually moving today.
  fs.appendFileSync(older, [
    rec({ type: 'cost-state', totalCostUSD: 9, sessionId: 'aaaaaaaa-0000-0000-0000-000000000002' }),
    rec({ type: 'ai-title', title: 'Older one' }),
  ].join('\n') + '\n');
  fs.utimesSync(older, new Date(), new Date());
  list = L.listSessions('/Users/someone/project');
  check('touched-but-stale session keeps its place', list[1].id.endsWith('0002'), list.map((s) => s.id.slice(0, 4)).join(','));
  check('stale session reports the conversation time', list[1].lastTs === Date.parse('2026-09-01T10:00:00Z'));

  // No timestamp at all anywhere: the mtime is the only signal left.
  const untimed = path.join(projectDir, 'aaaaaaaa-0000-0000-0000-000000000004.jsonl');
  fs.writeFileSync(untimed, rec({ type: 'last-prompt', sessionId: 'x' }) + '\n');
  list = L.listSessions('/Users/someone/project');
  check('a transcript with no timestamps falls back to mtime', list[0].id.endsWith('0004') && list[0].lastTs > 0);
  fs.unlinkSync(untimed);
  check('unknown workspace lists nothing', L.listSessions('/Users/nobody/nowhere').length === 0);

  // ---- which session is on screen ------------------------------------------
  // Shape as the official 2.1.332 manager keeps it: `sessionPanels` maps a
  // session id to a per-panel comms object whose `isVisible()` reads the
  // WebviewPanel's `visible`. A panel object itself has no `visible` field.
  const summaries = [
    { id: 's-new', file: '', mtime: 3, size: 0, title: '', lastTs: 3 },
    { id: 's-old', file: '', mtime: 1, size: 0, title: '', lastTs: 1 },
  ];
  const comms = (visible) => ({ isVisible: () => visible, reveal: () => {} });
  const tabsOf = (n, opts = {}) => ({
    all: [{
      isActive: opts.activeGroup !== false,
      tabs: Array.from({ length: n }, () => ({ input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } })),
    }],
  });
  // Wire activeTab into a group the same way vscode.window.tabGroups does.
  const wireActive = (groups) => {
    for (const g of groups.all) g.activeTab = g.tabs[g.tabs.length - 1];
    return groups;
  };
  const mgr = (ids, active, visible) =>
    ({ sessionPanels: new Map(ids.map((id) => [id, comms(visible === id)])), activeSessionId: active });

  check('no manager captured: newest answers',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(1), undefined), null) === 's-new');
  check('no Claude tab open: newest answers',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(0), mgr(['s-old'], 's-old', 's-old')), 's-old') === 's-new');
  check('the visible panel wins, whatever tab count says',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(5), mgr(['s-new', 's-old'], 's-new', 's-old')), 's-new') === 's-old');
  check('a blank Claude tab in front: the visible session still answers',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(5), mgr(['s-old'], 's-old', 's-old')), 's-old') === 's-old');
  check('nothing visible, focus elsewhere: the manager active id answers',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(2), mgr(['s-old', 's-new'], 's-old')), 's-old') === 's-old');
  check('nothing visible and one bound tab: it answers',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(1), mgr(['s-old'], undefined)), null) === 's-old');
  check('two bound tabs, none visible, no active record: no guess',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(2), mgr(['s-old', 's-new'], undefined)), null) === null);
  check('a blank Claude tab in front with nothing visible: no guess',
    L.pickActiveSession(summaries, L.openClaudeTabs(wireActive(tabsOf(2)), mgr(['s-old'], undefined)), null) === null);
  check('a visible panel with no transcript here still names that session',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(1), mgr(['s-elsewhere'], 's-elsewhere', 's-elsewhere')), 's-elsewhere') === 's-elsewhere');
  check('an active id with no transcript here is ignored when nothing is visible',
    L.pickActiveSession(summaries, L.openClaudeTabs(tabsOf(1), mgr(['s-elsewhere'], 's-elsewhere')), 's-elsewhere') === null);
  check('unknown workspace and a tab open: nothing',
    L.pickActiveSession([], L.openClaudeTabs(tabsOf(1), mgr(['s-old'], 's-old', 's-old')), 's-old') === null);
  check('activeIsClaudeTab sees the focused webview',
    L.openClaudeTabs(wireActive(tabsOf(2)), undefined).activeIsClaudeTab === true);
  check('a plain WebviewPanel value is read by its visible field',
    L.openClaudeTabs(tabsOf(1), { sessionPanels: new Map([['s-old', { visible: true }]]) }).visibleIds[0] === 's-old');
  check('a panel that throws in isVisible() is not visible',
    L.openClaudeTabs(tabsOf(1), { sessionPanels: new Map([['s-old', { isVisible() { throw new Error('x'); } }]]) }).visibleIds.length === 0);
  check('activeIsClaudeTab is false when focus is elsewhere',
    L.openClaudeTabs({ all: [{ isActive: true, activeTab: { input: { viewType: 'default' } }, tabs: [{ input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }] }] }, undefined).activeIsClaudeTab === false);

  // ---- subagent transcripts ------------------------------------------------
  const sid = 'aaaaaaaa-0000-0000-0000-000000000001';
  const subDir = path.join(projectDir, sid, 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  const agentFile = path.join(subDir, 'agent-abc123.jsonl');
  fs.writeFileSync(agentFile, [
    rec({ type: 'user', isSidechain: true, agentId: 'abc123', timestamp: '2026-10-01T11:01:00Z',
      message: { content: 'Review the uncommitted changes strictly' } }),
    rec({ type: 'assistant', isSidechain: true, agentId: 'abc123', timestamp: '2026-10-01T11:01:30Z',
      message: { content: [{ type: 'text', text: 'done' }] } }),
  ].join('\n') + '\n');
  const runs = L.listSubagents(file);
  check('subagent run listed with prompt title', runs.length === 1 && runs[0].id === 'abc123' && runs[0].title.includes('Review the uncommitted'));
  check('subagent run carries its first timestamp', runs[0].ts === '2026-10-01T11:01:00Z');
  const near = L.subagentsForCall(runs, '2026-10-01T11:00:30Z');
  const far = L.subagentsForCall(runs, '2026-10-01T12:00:00Z');
  check('call window matches runs started just after it', near.length === 1);
  check('call window excludes unrelated calls', far.length === 0);
  check('no subagents dir lists nothing', L.listSubagents(path.join(projectDir, 'aaaaaaaa-0000-0000-0000-000000000002.jsonl')).length === 0);
  const agentLedger = new L.SessionLedger(agentFile, true);
  const agentSnap = await agentLedger.load();
  check('subagent transcript projects its own rows', agentSnap.rows.length === 2 && agentSnap.rows[0].kind === 'user');

  // ---- detail reader -------------------------------------------------------
  const full = await ledger.load();
  const toolRow = full.rows.find((r) => r.kind === 'tool');
  check('fixture has a tool row for the detail test', Boolean(toolRow));
  if (toolRow) {
    const detail = await L.readRowDetail(file, toolRow.byteStart, toolRow.byteEnd);
    check('tool detail carries the input JSON', typeof detail.toolInput === 'string' && detail.toolInput.includes('"file_path"'));
    check('tool detail splices the later result record in', detail.toolResult === 'body of x');
    check('raw detail is the stored record', detail.raw.includes('"tool_use"') && detail.raw.includes('"Read"'));
    check('clean detail is not flagged truncated', detail.truncated === false);
  }
  const asstRow = full.rows.find((r) => r.kind === 'assistant' && r.text === 'tail text');
  check('fixture has the streamed assistant row', Boolean(asstRow));
  if (asstRow) {
    const detail = await L.readRowDetail(file, asstRow.byteStart, asstRow.byteEnd);
    check('assistant detail carries model and stop reason', detail.model === 'm' && detail.stopReason === 'end_turn');
    check('assistant detail carries the text as preview', detail.preview === 'tail text');
    check('assistant detail has no tool section', detail.toolInput === undefined && detail.toolResult === undefined);
  }
  // a response with thinking + tool calls exposes all three parts
  const callRow = full.rows.find((r) => r.kind === 'tool');
  if (callRow) {
    const detail = await L.readRowDetail(file, callRow.byteStart, callRow.byteEnd);
    check('tool detail names the call', Array.isArray(detail.toolUses) && detail.toolUses[0].name === 'Read');
  }

  fs.rmSync(root, { recursive: true, force: true });
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir;
})().catch((e) => {
  console.log('FAIL suite threw — ' + e.stack);
  fails++;
});

process.on('exit', () => {
  if (fails) {
    console.log(`FAILURES: ${fails}`);
    process.exitCode = 1;
  }
});
