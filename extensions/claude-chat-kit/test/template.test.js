// The template-tab feature: the host's cc_delegate verdict matrix and the two
// webview inserts (the store send() intercept and the initialPrompt kick),
// evaluated the way they land in the bundles.
//
//   bash test/run.sh template
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT = require('./helpers').EXT;

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

const compiled = fs.readFileSync(require('./helpers').ART + '/extension.js', 'utf8') + `
;globalThis.__X = {
  HOST_CASE_SNIPPET, HOST_FN,
  ANCHOR_TPL_CALL_SHAPE, ANCHOR_TPL_KICK_SHAPE,
  tplCallReplace, tplKickInsert, TPL_FN,
  MARKER_TPL_SEND, MARKER_TPL_SEND_END, MARKER_TPL_KICK, MARKER_TPL_KICK_END, MARKER_TPL_FN,
};
`;
class EE { constructor() { this.event = () => () => ({ dispose() {} }); } fire() {} dispose() {} }
const vscodeApi = {
  EventEmitter: EE,
  ThemeColor: class {},
  Uri: { file: (p) => ({ fsPath: p }) },
  window: { registerFileDecorationProvider: () => ({ dispose() {} }) },
  workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
  extensions: { getExtension: () => undefined },
};
const stub = new Proxy(vscodeApi, { get: (t, k) => (k in t ? t[k] : vscodeApi) });
const sandbox = {
  require: (id) => (id === 'vscode' || id.startsWith('.') ? stub : require(id)),
  module: { exports: {} }, exports: {}, console, process, Buffer,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(compiled, sandbox, { filename: 'e.js' });
const X = sandbox.__X;

// `window` is the webview global the inserts talk through; the inserts are
// evaluated with new Function in this test's own realm, so give that realm
// one. `fresh()` resets its per-test state between cases.
if (!('window' in globalThis)) globalThis.window = globalThis;
const w = globalThis.window;
const fresh = () => { delete w.__ccTplKick; delete w.__ccTplAt; delete w.__ccTplStore; };

// ---------------------------------------------------------------------------
// The cc_delegate verdict matrix. The snippet is wrapped the same way the
// dispatcher runs it: inside the switch of an async function whose `this` is
// the panel's comms (irrelevant here — the case reaches the manager through
// globalThis.__ccTplMgr) and with ccV() handed in.
// ---------------------------------------------------------------------------
function makeVscode(over) {
  const tab = (label, pinned, opts = {}) => ({
    label,
    isPinned: pinned,
    input: { viewType: opts.viewType || 'mainThreadWebview-claudeVSCodePanel' },
  });
  return {
    window: {
      tabGroups: over.tabGroups,
    },
    workspace: {
      getConfiguration: () => ({
        get: (k, d) =>
          k === 'templateTab'
            ? over.enabled ?? d
            : k === 'revealContextPanel'
              ? over.revealContextPanel ?? d
              : d,
      }),
    },
    extensions: {
      getExtension: (id) =>
        id === 'phoebechibi.claude-context-panel' ? over.cockpit : undefined,
    },
    commands: {
      opened: [],
      async executeCommand(cmd, ...args) { this.opened.push([cmd, ...args]); return undefined; },
    },
    tab,
  };
}
function makeManager(nClaudeTabs, nSessions, extra = {}) {
  return {
    sessionPanels: new Map(Array.from({ length: nSessions }, (_, i) => ['s' + i, {}])),
    claudeTabs: () => Array.from({ length: nClaudeTabs }, (_, i) => ({})),
    ...extra,
  };
}
async function runDelegate(vscodeStub, request) {
  const body = 'return (async()=>{switch("cc_delegate"){' + X.HOST_CASE_SNIPPET + '}})()';
  delete globalThis.__ccTplMgr;
  globalThis.__ccTplMgr = vscodeStub.__mgr || undefined;
  // No `globalThis` parameter: the case must reach the Node global itself,
  // exactly as it does inside the extension host. ccLog/ccLogX are file-scope
  // helpers in the real bundle (hoisted from the appended host tail); here
  // they record.
  const logs = [];
  const fn = new Function('$', 'ccV', 'ccLog', 'ccLogX', body);
  const host = { channels: new Map() };
  const r = await fn.call(host, { request }, () => vscodeStub, (m) => logs.push(m), (m) => logs.push(m));
  r.__logs = logs;
  return r;
}

(async () => {
  const claudeTab = (pinned) => ({
    isPinned: pinned,
    input: { viewType: 'mainThreadWebview-claudeVSCodePanel' },
  });

  // -- refusals, most specific first ----------------------------------------
  // The pinned+locked shape is informational only (the API has been observed
  // to disagree with the UI); the census is the gate.
  const tmplGroups = (groups) => ({ tabGroups: { all: groups } });
  const grp = (lock, tabs) => ({ lock, tabs });

  let vs = makeVscode({
    enabled: false,
    ...tmplGroups([grp(true, [claudeTab(true)])]),
  });
  vs.__mgr = makeManager(1, 0);
  let r = await runDelegate(vs, { text: 'hi' });
  check('setting off refuses', r && r.delegated === false, JSON.stringify(r));

  vs = makeVscode(tmplGroups([]));
  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('no groups at all still hands off (shape is advisory)', r.delegated === true, JSON.stringify(r));
  check('the observed shape lands in the log', (r.__logs || []).some((m) => m.includes('template shape: none')),
    JSON.stringify(r.__logs));

  vs = makeVscode(tmplGroups([grp(true, [claudeTab(true)])]));
  r = await runDelegate(vs, { text: 'hi' });
  check('a missing manager capture refuses', r.delegated === false && r.why === 'host', JSON.stringify(r));

  // -- the census: at most one sessionless Claude tab ------------------------
  vs.__mgr = makeManager(2, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('two blank tabs (template + one more) refuse', r.delegated === false && r.why === 'blank-census', JSON.stringify(r));

  vs.__mgr = makeManager(2, 1);
  r = await runDelegate(vs, { text: 'hi' });
  check('template + one bound session delegates', r.delegated === true, JSON.stringify(r));
  check('the handoff opens the New-session command with the prompt',
    vs.commands.opened.length === 1 && vs.commands.opened[0][0] === 'claude-vscode.primaryEditor.open' &&
      vs.commands.opened[0][1] === undefined && vs.commands.opened[0][2] === 'hi',
    JSON.stringify(vs.commands.opened));

  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hello world' });
  check('a single blank tab delegates', r.delegated === true, JSON.stringify(r));

  r = await runDelegate(vs, { text: 'again' });
  check('a second handoff inside the cooldown refuses', r.delegated === false && r.why === 'cooldown', JSON.stringify(r));
  check('the cooldown did not fire the command twice', vs.commands.opened.length === 2,
    vs.commands.opened.length + '');

  // -- the Cockpit linkage ---------------------------------------------------
  // Same shape as the extension manifest: the view lives under a container
  // key, so the check must look inside the arrays, not at the keys.
  const cockpit = (opts = {}) => ({
    isActive: opts.active !== false,
    packageJSON: {
      contributes: {
        views: opts.views || {
          claudeContextPanel: [{ type: 'webview', id: 'claudeContextPanelView' }],
        },
      },
    },
  });

  vs = makeVscode({ ...tmplGroups([]), cockpit: cockpit() });
  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('the new tab reveals Cockpit without taking focus',
    r.delegated === true && vs.commands.opened.length === 2 &&
      vs.commands.opened[1][0] === 'claudeContextPanelView.focus' &&
      vs.commands.opened[1][1] && vs.commands.opened[1][1].preserveFocus === true,
    JSON.stringify(vs.commands.opened));

  vs = makeVscode({ ...tmplGroups([]), cockpit: cockpit(), revealContextPanel: false });
  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('revealContextPanel off leaves the panel alone',
    r.delegated === true && vs.commands.opened.length === 1, JSON.stringify(vs.commands.opened));

  vs = makeVscode({ ...tmplGroups([]), cockpit: cockpit({ active: false }) });
  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('a Cockpit that is not loaded is left alone',
    r.delegated === true && vs.commands.opened.length === 1 &&
      r.__logs.some((m) => m.includes('reveal context: not active')),
    JSON.stringify({ opened: vs.commands.opened, logs: r.__logs }));

  vs = makeVscode({ ...tmplGroups([]), cockpit: cockpit({ views: { other: [{ id: 'nope' }] } }) });
  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('a Cockpit without the Context view is left alone',
    r.delegated === true && vs.commands.opened.length === 1 &&
      r.__logs.some((m) => m.includes('reveal context: view missing')),
    JSON.stringify({ opened: vs.commands.opened, logs: r.__logs }));

  vs = makeVscode(tmplGroups([]));
  vs.__mgr = makeManager(1, 0);
  r = await runDelegate(vs, { text: 'hi' });
  check('no Cockpit at all is a no-op',
    r.delegated === true && vs.commands.opened.length === 1 &&
      r.__logs.some((m) => m.includes('reveal context: no cockpit')),
    JSON.stringify({ opened: vs.commands.opened, logs: r.__logs }));

  vs = makeVscode({ ...tmplGroups([]), cockpit: cockpit() });
  vs.__mgr = makeManager(1, 0);
  const passThrough = vs.commands.executeCommand.bind(vs.commands);
  vs.commands.executeCommand = async (cmd, ...args) => {
    if (cmd === 'claudeContextPanelView.focus') throw new Error('focus refused');
    return passThrough(cmd, ...args);
  };
  r = await runDelegate(vs, { text: 'hi' });
  check('a refused reveal never fails the handoff',
    r.delegated === true && vs.commands.opened.length === 1 &&
      r.__logs.some((m) => m.includes('reveal context: focus refused')),
    JSON.stringify({ opened: vs.commands.opened, logs: r.__logs }));

  // -- command failure is not a delegation ----------------------------------
  vs = makeVscode(tmplGroups([grp(true, [claudeTab(true)])]));
  vs.__mgr = makeManager(1, 0);
  vs.commands.executeCommand = async () => { throw new Error('boom'); };
  r = await runDelegate(vs, { text: 'hi' });
  check('a failing handoff reports not-delegated', r.delegated === false && /boom/.test(r.error || ''), JSON.stringify(r));
  check('a failing handoff releases the cooldown', !vs.__mgr.__ccTplAt, String(vs.__mgr.__ccTplAt));

  // ---------------------------------------------------------------------------
  // ccTplAsk — the ask the composer call site defers to — plus the call-site
  // replacement itself, built against the real bundle's spelling.
  // ---------------------------------------------------------------------------
  const callMatch = X.ANCHOR_TPL_CALL_SHAPE.exec(
    'await $.send(K1,B,k1,{kind:"human"},{inlinePastes:Y1}),N1()',
  );
  check('the call anchor captures store, text, attachments, options and pastes',
    !!callMatch && callMatch.slice(1).join(',') === '$,K1,B,k1,{inlinePastes:Y1},Y1',
    callMatch && callMatch[0]);
  const replaced = callMatch
    ? X.tplCallReplace(callMatch[1], callMatch[2], callMatch[3], callMatch[4], callMatch[5], callMatch[6])
    : '';
  check('the call-site wrap parses inside the async handler', (() => {
    try {
      new Function('$', 'K1', 'B', 'k1', 'Y1', 'N1', 'ccTplAsk',
        'return (async()=>{' + replaced + ',N1()})');
      return true;
    } catch (e) { console.log('  syntax: ' + e.message); return false; }
  })());
  check('the wrap keeps the original send on the refusal path',
    replaced.includes('$.send(K1,B,k1,{kind:"human"},{inlinePastes:Y1})'), replaced.slice(0, 90));

  const ask = new Function('window', 'return ' + X.TPL_FN)(w);
  const conn = (reply) => {
    const calls = [];
    return {
      calls,
      getConnection: async () => ({
        sendRequest: async (req) => { calls.push(req); return reply; },
      }),
    };
  };

  fresh();
  const a1 = { messages: { value: [] }, ...conn({ delegated: true }) };
  check('a blank session hands off and reports it',
    (await ask(a1, 'hello', [], { inlinePastes: [] })) === true &&
    a1.calls.length === 1 && a1.calls[0].type === 'cc_delegate' && a1.calls[0].text === 'hello',
    JSON.stringify(a1.calls));
  check('a handoff starts the cooldown', !!w.__ccTplAt, String(w.__ccTplAt));

  fresh();
  const a2 = { messages: { value: [] }, ...conn({ delegated: false }) };
  check('a refusal keeps the prompt and releases the cooldown',
    (await ask(a2, 'hello', [], { inlinePastes: [] })) === false && !w.__ccTplAt,
    String(w.__ccTplAt));

  fresh();
  const a3 = { messages: { value: [{ uuid: '1', type: 'user' }] }, ...conn({ delegated: true }) };
  check('a session that has asked never engages', (await ask(a3, 'hello', [], { inlinePastes: [] })) === false &&
    a3.calls.length === 1 && a3.calls[0].type === 'cc_delegate_probe' && a3.calls[0].nonblank === 1,
    JSON.stringify(a3.calls));

  fresh();
  const a3b = { messages: { value: [{ uuid: 'x', type: 'system' }] }, ...conn({ delegated: true }) };
  check('placeholder rows without a user record still count as blank',
    (await ask(a3b, 'hello', [], { inlinePastes: [] })) === true &&
    a3b.calls.length === 1 && a3b.calls[0].type === 'cc_delegate',
    JSON.stringify(a3b.calls));

  fresh();
  const a4 = { messages: { value: [] }, ...conn({ delegated: true }) };
  check('attachments keep the prompt and probe why',
    (await ask(a4, 'hello', [{ mime: 'image/png' }], { inlinePastes: [] })) === false &&
    a4.calls.length === 1 && a4.calls[0].type === 'cc_delegate_probe' && a4.calls[0].att === 1,
    JSON.stringify(a4.calls));

  fresh();
  const a5 = { messages: { value: [] }, ...conn({ delegated: true }) };
  check('pastes keep the prompt and probe why',
    (await ask(a5, 'hello', [], { inlinePastes: ['p1'] })) === false &&
    a5.calls.length === 1 && a5.calls[0].type === 'cc_delegate_probe' && a5.calls[0].ip === 1,
    JSON.stringify(a5.calls));

  fresh();
  w.__ccTplAt = Date.now();
  const a6 = { messages: { value: [] }, ...conn({ delegated: true }) };
  check('the cooldown blocks a second ask and probes',
    (await ask(a6, 'hello', [], { inlinePastes: [] })) === false &&
    a6.calls.length === 1 && a6.calls[0].type === 'cc_delegate_probe' && a6.calls[0].cold === 1,
    JSON.stringify(a6.calls));
  fresh();

  const a7 = { messages: { value: [] }, getConnection: async () => { throw new Error('no route'); } };
  check('a broken route probes its error instead of failing silently',
    (await ask(a7, 'hello', [], { inlinePastes: [] })) === false);
  fresh();

  // -- the initialPrompt kick ------------------------------------------------
  const kickHit = X.ANCHOR_TPL_KICK_SHAPE.exec('i(()=>{if(p4)cmp.current?.setInputText(p4),store.initialPrompt.value=void 0},[store,p4])');
  check('the kick anchor captures composer, prompt and store',
    !!kickHit && kickHit.slice(1).join(',') === 'cmp,p4,store', kickHit && kickHit.slice(1).join(','));
  const kins = X.tplKickInsert('cmp', 'p4', 'store');
  const effectOf = (store, prompt) => {
    const composer = {
      cleared: 0,
      current: { setInputText(t) { this.last = t; store.__cleared = (store.__cleared || 0) + 1; } },
    };
    const body = 'return ()=>{if(p4)cmp.current?.setInputText(p4),store.initialPrompt.value=void 0' +
      kins.slice(X.MARKER_TPL_KICK.length, kins.length - X.MARKER_TPL_KICK_END.length) + '};';
    const effect = new Function('cmp', 'p4', 'store', body)(composer, prompt, store);
    return { composer, run: () => effect() };
  };
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

  fresh();
  const k1 = { messages: { value: [] }, initialPrompt: { value: undefined }, sent: [], send(...a) { this.sent.push(a); } };
  const e1 = effectOf(k1, 'run this');
  e1.run();
  await sleep(130);
  check('the kick sends the parked prompt once', k1.sent.length === 1 && k1.sent[0][0] === 'run this' &&
    k1.sent[0][3] && k1.sent[0][3].kind === 'human', JSON.stringify(k1.sent));
  check('the kick clears the composer before sending', e1.composer.current.last === '' &&
    k1.sent.length === 1, JSON.stringify(e1.composer.current.last));

  fresh();
  const k2 = { messages: { value: [{ uuid: 'x', type: 'user' }] }, initialPrompt: { value: undefined }, sent: [], send(...a) { this.sent.push(a); } };
  effectOf(k2, 'run this').run();
  await sleep(130);
  check('a session that already has messages is never kicked', k2.sent.length === 0, JSON.stringify(k2.sent));

  fresh();
  const k3 = { messages: { value: [] }, initialPrompt: { value: undefined }, sent: [], send(...a) { this.sent.push(a); } };
  const e3 = effectOf(k3, undefined);
  e3.run();
  await sleep(130);
  check('a tab opened without a prompt schedules nothing', k3.sent.length === 0);

  fresh();

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
