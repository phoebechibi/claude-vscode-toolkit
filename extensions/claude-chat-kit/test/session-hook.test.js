const fs = require('fs');
const path = require('path');

const SRC = require('path').join(__dirname, '..') + '/src/extension.ts';
const src = fs.readFileSync(SRC, 'utf8');
function konst(name) {
  const re = new RegExp('const ' + name + ' =([\\s\\S]*?);\\n', 'm');
  const hit = re.exec(src);
  if (!hit) throw new Error('missing ' + name);
  return eval(hit[1]);
}
const SNIPPET = konst('SESSION_SNIPPET');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

function makeRpc(opts) {
  const o = opts || {};
  global.window = {};
  const rpc = {
    calls: 0,
    base: o.base || [
      { type: 'user', uuid: 'new-1', message: { role: 'user', content: [{ type: 'text', text: 'after compaction' }] } },
      { type: 'assistant', uuid: 'new-2', message: { role: 'assistant', content: [{ type: 'text', text: 'post answer' }] } },
    ],
    records: o.records === undefined ? [
      { type: 'user', uuid: 'old-1', message: { role: 'user', content: [{ type: 'text', text: 'before compaction' }] }, timestamp: '2026-10-01T09:00:00Z' },
      { type: 'assistant', uuid: 'old-2', message: { role: 'assistant', content: [{ type: 'text', text: 'old answer' }] }, timestamp: '2026-10-01T09:01:00Z' },
    ] : o.records,
    getSession(sid, purpose) {
      return Promise.resolve({
        type: 'get_session_response',
        messages: this.base.slice(),
        sessionDiffs: [{ k: 1 }],
        liveInOtherSurface: true,
      });
    },
    sendRequest(req) {
      rpc.calls++;
      if (req.type !== 'cc_history') throw new Error('unexpected ' + req.type);
      if (o.hostFails) return Promise.reject(new Error('host down'));
      return Promise.resolve({ type: 'cc_history_response', ready: true, records: rpc.records, messages: [] });
    },
  };
  new Function(SNIPPET).call(rpc);
  return rpc;
}

(async () => {
  let rpc = makeRpc();
  let res = await rpc.getSession('s1', 'transcript_open');
  check('recovered records are prepended', res.messages.length === 4 &&
    res.messages[0].uuid === 'old-1' && res.messages[3].uuid === 'new-2',
    res.messages.map((m) => m.uuid).join(','));
  check('prepended records keep their own text', res.messages[0].message.content[0].text === 'before compaction');
  check('the host response keeps its other fields', res.sessionDiffs.length === 1 && res.liveInOtherSurface === true);
  check('the history request is made once per load', rpc.calls === 1, String(rpc.calls));
  check('a successful splice is reported as injected', window.__ccHistState === 'injected', String(window.__ccHistState));
  check('the splice also reports where the recovered prompts end',
    window.__ccHistCut === 1, String(window.__ccHistCut));
  check('the view is told how many rows it gained', window.__ccRowExtra === 2,
    String(window.__ccRowExtra));

  res = await rpc.getSession('s1', 'transcript_open');
  check('a second load still prepends (host is cached, not the wrapper)', res.messages.length === 4);

  // Already complete: nothing to add.
  rpc = makeRpc({ records: [] });
  res = await rpc.getSession('s1', 'transcript_open');
  check('no records: the transcript is untouched', res.messages.length === 2);
  check('nothing to splice reports none', window.__ccHistState === 'none', String(window.__ccHistState));
  check('no splice leaves no extra headroom', window.__ccRowExtra === 0, String(window.__ccRowExtra));

  // The native path already returned them: uuid dedupe keeps one copy each.
  rpc = makeRpc();
  rpc.base = [
    { type: 'user', uuid: 'old-1', message: { role: 'user', content: [{ type: 'text', text: 'before compaction' }] } },
    ...rpc.base,
  ];
  res = await rpc.getSession('s1', 'transcript_open');
  check('already-present turns are not duplicated', res.messages.length === 3,
    res.messages.map((m) => m.uuid).join(','));
  check('an already-complete transcript reports none', window.__ccHistState === 'none', String(window.__ccHistState));
  check('the duplicate is not reordered', res.messages[0].uuid === 'old-1' && res.messages[1].uuid === 'new-1');

  // diff_refresh must not pay for a transcript read.
  rpc = makeRpc();
  res = await rpc.getSession('s1', 'diff_refresh');
  check('diff_refresh is passed straight through', rpc.calls === 0 && res.messages.length === 2, String(rpc.calls));
  check('diff_refresh does not claim a state', window.__ccHistState === undefined, String(window.__ccHistState));

  // A failing host must not break the transcript.
  rpc = makeRpc({ hostFails: true });
  res = await rpc.getSession('s1', 'transcript_open');
  check('host failure leaves the transcript as-is', res.messages.length === 2, JSON.stringify(res.messages.length));
  check('host failure is reported so the fallback block can appear', window.__ccHistState === 'error', String(window.__ccHistState));

  // A getSession error must still reject.
  rpc = makeRpc();
  rpc.getSession = function () { return Promise.reject(new Error('nope')); };
  new Function(SNIPPET).call(rpc);
  let rejected = false;
  try { await rpc.getSession('s1'); } catch (e) { rejected = /nope/.test(e.message); }
  check('getSession rejections still reject', rejected);

  // Installing twice must not double-wrap.
  rpc = makeRpc();
  new Function(SNIPPET).call(rpc);
  new Function(SNIPPET).call(rpc);
  res = await rpc.getSession('s1', 'transcript_open');
  check('re-installing does not double-prepend', res.messages.length === 4, String(res.messages.length));

  // The card bridges must exist before any getSession call: a brand-new
  // conversation never makes one (the view takes its id from the CLI's init
  // line and never re-enters getSession), and the hook's capability claim
  // depends on the page being able to announce.
  rpc = makeRpc();
  check('the card bridges exist before getSession is ever called',
    typeof window.__ccCards === 'function' && typeof window.__ccCardCap === 'function' &&
      typeof window.__ccToolTimes === 'function');
  rpc.sendRequest = (req) => { rpc.last = req; return Promise.resolve({ type: 'cc_cap_response', ok: true }); };
  await window.__ccCardCap();
  check('the announce asks the host for a capability claim',
    !!rpc.last && rpc.last.type === 'cc_cap', JSON.stringify(rpc.last));
  check('and carries no invented session id',
    !!rpc.last && rpc.last.sessionId === undefined, String(rpc.last && rpc.last.sessionId));

  // A session id learned later is remembered even by a diff_refresh call.
  rpc = makeRpc();
  await rpc.getSession('s9', 'diff_refresh');
  check('a diff_refresh call still records the session id',
    window.__ccSessionId === 's9', String(window.__ccSessionId));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
