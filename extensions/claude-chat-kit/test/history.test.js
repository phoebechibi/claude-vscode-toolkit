const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const EXT = require('./helpers').EXT;
const src = fs.readFileSync(path.join(EXT, 'src/extension.ts'), 'utf8');
function konst(name) {
  const re = new RegExp('const ' + name + ' =([\\s\\S]*?);\\n', 'm');
  const hit = re.exec(src);
  if (!hit) throw new Error('missing ' + name);
  return eval(hit[1]);
}
const HOST_FN = konst('HOST_FN');
const CASE = konst('HOST_CASE_SNIPPET');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

const mod = new Module(require('./helpers').ART + '/cc-host-hist.js');
mod.filename = require('./helpers').ART + '/cc-host-hist.js';
mod.paths = Module._nodeModulePaths('/tmp');
mod._compile(HOST_FN + '\nmodule.exports={ccSessionHistory,ccHistRecord,ccFindHistory};\n', require('./helpers').ART + '/cc-host-hist.js');
const { ccSessionHistory, ccHistRecord, ccFindHistory } = mod.exports;

const textOf = (rec) =>
  ((rec && rec.message && rec.message.content) || [])
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');
const allText = (res) => (res.records || []).map(textOf).join('\n');

// ---- fixture ---------------------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-hist-'));
const projectDir = path.join(root, 'projects', '-Users-someone-project');
fs.mkdirSync(projectDir, { recursive: true });
const SID = '11111111-2222-3333-4444-555555555555';
const file = path.join(projectDir, SID + '.jsonl');
const rec = (o) => JSON.stringify(o);
const lines = [
  // The recovery path only runs above the official 5 MB skip line.
  rec({ type: 'system', subtype: 'pad', pad: 'x'.repeat(5 * 1024 * 1024 + 4096) }),
  rec({ type: 'user', uuid: 'u-1', origin: { kind: 'human' }, timestamp: '2026-10-01T10:00:00Z', message: { content: 'first question' } }),
  rec({ type: 'assistant', uuid: 'u-2', timestamp: '2026-10-01T10:00:05Z', requestRef: 'ref-1', userType: 'external',
    message: { content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'first answer' }], usage: { input_tokens: 5 } } }),
  // sessions whose model streams one block per message write the reasoning as
  // its own assistant line, with no text at all
  rec({ type: 'assistant', uuid: 'u-th', timestamp: '2026-10-01T10:00:06Z', message: { content: [{ type: 'thinking', thinking: 'solo thought' }] } }),
  // a call and its result: the result is a separate user line of its own
  rec({ type: 'assistant', uuid: 'u-3', timestamp: '2026-10-01T10:00:07Z', message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.ts' } }] } }),
  rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'file body' }] } }),
  // tool plumbing: user role, no text, not human
  rec({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
  // slash-command expansion: user role with text, still not something typed
  rec({ type: 'user', origin: { kind: 'agent' }, message: { content: '<command-name>/compact</command-name>' } }),
  // subagent sidechain
  rec({ type: 'user', isSidechain: true, origin: { kind: 'human' }, message: { content: 'sidechain prompt' } }),
  rec({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted' }),
  rec({ type: 'user', isCompactSummary: true, message: { content: 'summary of it all' } }),
  rec({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-10-01T11:00:00Z', message: { content: [{ type: 'text', text: 'second question' }] } }),
  rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'second answer' }] } }),
  '',
];
fs.writeFileSync(file, lines.join('\n'));

(async () => {
  process.env.CLAUDE_CONFIG_DIR = root;

  const res = await ccSessionHistory(SID);
  check('ready after a session id resolves', res.ready === true, JSON.stringify(res.ready));
  check('the restored turns keep the call and its result',
    res.records.length === 5, JSON.stringify(res.records.map((r) => r.message.role)));
  check('boundary count is the lost half', res.boundary && res.boundary.count === 4, JSON.stringify(res.boundary));
  check('first message is the human prompt',
    res.records[0].message.role === 'user' && textOf(res.records[0]) === 'first question',
    JSON.stringify(textOf(res.records[0])));
  check('first timestamp survives', res.records[0].timestamp === '2026-10-01T10:00:00Z', res.records[0].timestamp);
  check('the answer text survives', textOf(res.records[1]) === 'first answer', JSON.stringify(textOf(res.records[1])));
  check('tool results are not messages', !allText(res).includes('ok'));
  check('slash-command expansions are not messages', !allText(res).includes('command-name'));
  check('sidechains are not messages', !allText(res).includes('sidechain'));
  check('the compaction summary is not re-shown', !allText(res).includes('summary of it all'));
  check('post-boundary turns stay out of the block', !allText(res).includes('second'));
  check('nothing truncated in a small session', res.boundary.truncated === false);
  const rec0 = res.records[0];
  check('record is in the shape the view renders',
    rec0 && rec0.type === 'user' && rec0.uuid && rec0.message && rec0.message.role === 'user',
    JSON.stringify(rec0 && { type: rec0.type, uuid: !!rec0.uuid, role: rec0.message && rec0.message.role }));
  check('record keeps the text block', rec0 && rec0.message.content[0].text === 'first question');
  check('record keeps the timestamp', rec0 && rec0.timestamp === '2026-10-01T10:00:00Z');
  check('only text/thinking blocks survive',
    res.records[1].message.content.every((b) => b.type === 'text' || b.type === 'thinking'),
    JSON.stringify(res.records[1].message.content.map((b) => b.type)));
  check('thinking stays a thinking block', res.records[1].message.content[0].type === 'thinking' &&
    res.records[1].message.content[0].thinking === 'hmm');
  // The CLI writes a thought on its own line, and the view styles a thought
  // row the same way live or restored — so it stays a row of its own.
  check('a thought written on its own line is restored as a turn',
    res.records[2].message.content.length === 1 &&
    res.records[2].message.content[0].type === 'thinking' &&
    res.records[2].message.content[0].thinking === 'solo thought',
    JSON.stringify(res.records[2].message.content));
  check('session bookkeeping the view never reads is dropped',
    res.records[1].requestRef === undefined && res.records[1].userType === undefined &&
    res.records[1].message.usage === undefined && res.records[1].uuid === 'u-2',
    JSON.stringify(Object.keys(res.records[1])));
  const call = res.records[3];
  const result = res.records[4];
  check('the call keeps its tool_use block',
    call.message.content.length === 1 && call.message.content[0].type === 'tool_use' &&
    call.message.content[0].id === 'tu-1' && call.message.content[0].name === 'Read',
    JSON.stringify(call.message.content));
  check('a companion row carries the matching tool_result',
    result.type === 'user' && result.message.content.length === 1 &&
    result.message.content[0].type === 'tool_result' &&
    result.message.content[0].tool_use_id === 'tu-1' &&
    result.message.content[0].content[0].text === 'file body',
    JSON.stringify(result.message.content));
  check('the companion sits right after its call',
    res.records[4] === result && res.records[3] === call && res.records.length === 5);

  // ---- per-record budgets --------------------------------------------------
  const long = ccHistRecord({ type: 'assistant', uuid: 'a', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'x'.repeat(900) }] } });
  check('a long thought is cut to the block budget', long.message.content[0].thinking.length === 402,
    String(long.message.content[0].thinking.length));
  const dropped = ccHistRecord({ type: 'assistant', uuid: 'b', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'x' }] } }, false, true);
  check('a thought-only turn is dropped once the budget is spent', dropped === null, JSON.stringify(dropped));
  const kept = ccHistRecord({ type: 'assistant', uuid: 'c', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'reply' }] } }, false, true);
  check('a turn keeps its text when its thought is dropped',
    kept && kept.message.content.length === 1 && kept.message.content[0].type === 'text',
    JSON.stringify(kept && kept.message.content.map((b) => b.type)));

  // ---- cache ---------------------------------------------------------------
  const again = await ccSessionHistory(SID);
  check('unchanged file is served from cache', again.records === res.records);

  fs.appendFileSync(file, rec({ type: 'user', origin: { kind: 'human' }, message: { content: 'third question' } }) + '\n');
  const grown = await ccSessionHistory(SID);
  check('grown file re-parses', grown.records !== res.records);
  check('grown file still recovers the same half', grown.records.length === 5, String(grown.records.length));
  check('the appended turn is post-boundary, not pre', grown.boundary.count === 4, JSON.stringify(grown.boundary));

  // ---- unknown / unstarted sessions ---------------------------------------
  const other = await ccSessionHistory('99999999-9999-9999-9999-999999999999');
  check('unknown session: ready but empty', other.ready === true && other.boundary === null);
  const noId = await ccSessionHistory(undefined);
  check('no session id: not ready (webview retries)', noId.ready === false);
  const traversal = await ccSessionHistory('../../etc/passwd');
  check('path traversal is rejected', traversal.ready === false && traversal.records.length === 0);

  // ---- a session that was never compacted ---------------------------------
  const plain = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  fs.writeFileSync(path.join(projectDir, plain + '.jsonl'),
    [rec({ type: 'user', origin: { kind: 'human' }, message: { content: 'only turn' } }),
     rec({ type: 'assistant', message: { content: 'only answer' } })].join('\n'));
  const p = await ccSessionHistory(plain);
  check('no boundary, nothing to restore', p.boundary === null && p.ready === true);
  check('no compaction boundary means no records', p.boundary === null && p.records.length === 0);

  // ---- a small session that WAS compacted still restores -------------------
  // The size used to stand in for "the view already has it", but 2.1.332's
  // compact_boundary carries parentUuid:null and the view's walk back ends
  // there, so a sub-5 MB session can lose its whole pre-compaction half. The
  // reader must not take size as proof; the splice dedupes by uuid instead.
  const small = 'ffffffff-0000-1111-2222-333333333333';
  fs.writeFileSync(path.join(projectDir, small + '.jsonl'), [
    rec({ type: 'user', uuid: 's-1', origin: { kind: 'human' }, message: { content: 'small first question' } }),
    rec({ type: 'assistant', uuid: 's-2', message: { content: [{ type: 'text', text: 'small first answer' }] } }),
    rec({ type: 'system', subtype: 'compact_boundary', uuid: 's-bd', parentUuid: null, message: { content: 'Conversation compacted' } }),
    rec({ type: 'user', isCompactSummary: true, message: { content: 'summary' } }),
    rec({ type: 'user', origin: { kind: 'human' }, message: { content: [{ type: 'text', text: 'after compaction' }] } }),
  ].join('\n'));
  const sm = await ccSessionHistory(small);
  check('a small compacted session still returns its lost half',
    sm.boundary !== null && sm.boundary.count > 0 && sm.records.length > 0,
    JSON.stringify({ boundary: sm.boundary, records: sm.records.length }));
  check('it is the pre-boundary prompt that comes back',
    allText(sm).includes('small first question') && !allText(sm).includes('after compaction'),
    JSON.stringify(allText(sm).slice(0, 80)));

  // ---- several compactions: rows are shared out per segment ----------------
  const multi = 'cccccccc-dddd-eeee-ffff-000000000000';
  const segLines = [rec({ type: 'system', subtype: 'pad', pad: 'x'.repeat(5 * 1024 * 1024 + 4096) })];
  for (let segIndex = 0; segIndex < 3; segIndex++) {
    for (let t = 0; t < 8; t++) {
      segLines.push(rec({ type: 'user', origin: { kind: 'human' }, message: { content: `seg${segIndex} ask ${t}` } }));
      segLines.push(rec({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: `seg${segIndex} thought ${t}` }] } }));
      segLines.push(rec({ type: 'assistant', message: { content: [{ type: 'text', text: `seg${segIndex} say ${t}` }] } }));
      for (let c = 0; c < 12; c++) {
        const id = `t-${segIndex}-${t}-${c}`;
        segLines.push(rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `f${c}.ts` } }] } }));
        segLines.push(rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }));
      }
    }
    segLines.push(rec({ type: 'system', subtype: 'compact_boundary', content: 'compacted' }));
    segLines.push(rec({ type: 'user', isCompactSummary: true, message: { content: 'summary' } }));
  }
  fs.writeFileSync(path.join(projectDir, multi + '.jsonl'), segLines.join('\n'));

  const mres = await ccSessionHistory(multi);
  const calls = mres.records.flatMap((r) => (r.message.content || []).filter((b) => b.type === 'tool_use'));
  // A turn adds its companion row and its own row together, so the window can
  // overshoot its stop by one pair.
  check('one page is a bounded window of rows',
    mres.records.length <= 605, String(mres.records.length));
  check('the window starts at the seam, next to the compaction',
    calls.some((c) => c.id.startsWith('t-2-')) && mres.boundary.more === true,
    JSON.stringify(mres.boundary));
  check('the seam keeps the newest segment.s calls',
    calls.filter((c) => c.id.startsWith('t-2-')).length === 96,
    String(calls.filter((c) => c.id.startsWith('t-2-')).length));

  const far = await ccSessionHistory(multi, 2);
  const farCalls = far.records.flatMap((r) => (r.message.content || []).filter((b) => b.type === 'tool_use'));
  check('a deeper page reaches the older compactions',
    [0, 1, 2].every((seg) => farCalls.some((c) => c.id.startsWith('t-' + seg + '-'))),
    String(farCalls.length));
  check('the text of every segment survives to that page',
    [0, 1, 2].every((seg) => textOf({ message: { content: far.records.flatMap((r) => r.message.content || []) } }).includes(`seg${seg} ask`)),
    String(far.records.length));
  const thoughtRow = far.records.find((r) => (r.message.content || []).some((b) => b.type === 'thinking' && /seg0 thought/.test(b.thinking || '')));
  check('a thought of the oldest segment survives as its own row',
    thoughtRow && thoughtRow.message.content.length === 1,
    thoughtRow && JSON.stringify(thoughtRow.message.content.map((b) => b.type)));

  // ---- whole-file search ---------------------------------------------------
  const found = await ccFindHistory(multi, 'seg0 ask', 6);
  check('search reaches rows outside the painted page',
    found.ready === true && found.matches.length === 6,
    JSON.stringify({ total: found.total, n: found.matches.length }));
  check('a hit names the page that would paint it',
    found.matches.every((m) => m.page >= 1) && found.matches[0].page >= 1,
    JSON.stringify(found.matches[0]));
  check('a hit carries the line it was found in',
    /seg0 ask/.test(found.matches[0].text || ''), found.matches[0].text);
  check('every hit in the file is counted, not just the ones kept',
    found.total >= found.matches.length && found.total >= 8, String(found.total));
  const miss = await ccFindHistory(multi, 'phrase-that-is-not-there', 6);
  check('a miss is a clean answer', miss.ready === true && miss.total === 0);
  const short = await ccFindHistory(multi, 's', 6);
  check('one character is not a search', short.ready === false || short.total === 0);

  // ---- pages: the first paint is a window, the rest is on request ----------
  const paged = 'dddddddd-eeee-ffff-0000-111111111111';
  const wide = [rec({ type: 'system', subtype: 'pad', pad: 'x'.repeat(5 * 1024 * 1024 + 4096) })];
  for (let segIndex = 0; segIndex < 2; segIndex++) {
    for (let t = 0; t < 16; t++) {
      wide.push(rec({ type: 'user', origin: { kind: 'human' }, message: { content: `wide ${segIndex} ${t}` } }));
      wide.push(rec({ type: 'assistant', message: { content: [{ type: 'text', text: `reply ${segIndex} ${t}` }] } }));
      for (let c = 0; c < 10; c++) {
        const id = `w-${segIndex}-${t}-${c}`;
        wide.push(rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `w${c}.ts` } }] } }));
        wide.push(rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }));
      }
    }
    wide.push(rec({ type: 'system', subtype: 'compact_boundary', content: 'compacted' }));
    wide.push(rec({ type: 'user', isCompactSummary: true, message: { content: 'summary' } }));
  }
  fs.writeFileSync(path.join(projectDir, paged + '.jsonl'), wide.join('\n'));

  const first = await ccSessionHistory(paged, 1);
  const deeper = await ccSessionHistory(paged, 3);
  check('the first page is a window, not the whole history',
    deeper.records.length > first.records.length,
    first.records.length + ' → ' + deeper.records.length);
  check('the first page admits there is more', first.boundary.more === true, JSON.stringify(first.boundary));
  check('a deeper page can be complete',
    deeper.boundary.more === false || deeper.records.length > first.records.length,
    JSON.stringify(deeper.boundary));
  check('pages are cached separately', first.records !== deeper.records);

  // ---- the RPC case --------------------------------------------------------
  const runCase = (channels, request, enabled = true) => {
    const body = 'return (async()=>{switch("cc_history"){' + CASE + '}})()';
    const fn = new Function('$', 'ccV', 'ccReviewDiffs', 'ccFileStats', 'ccSessionHistory',
      'ccLog', 'ccBlocks', body);
    const D1 = { workspace: { getConfiguration: () => ({ get: (k) => (k === 'history' ? enabled : undefined) }) } };
    return fn.call({ channels }, { request }, () => D1, null, null, ccSessionHistory,
      () => {}, (recs) => (recs && recs.length ? 'blocks' : 'none'));
  };
  let r = await runCase(new Map([[ 'chan-1', { sessionId: SID } ]]), { channelId: 'chan-1' });
  check('case resolves the session through the channel', r.type === 'cc_history_response' && r.ready === true && r.records.length === 5,
    JSON.stringify({ type: r.type, ready: r.ready, n: r.records.length }));
  r = await runCase(new Map(), { channelId: 'nope' });
  check('unknown channel reports not-ready', r.ready === false && r.type === 'cc_history_response');
  r = await runCase(new Map([['chan-2', { sessionId: plain }]]), { channelId: 'chan-2' });
  check('case surfaces a compaction-free session', r.ready === true && r.boundary === null);
  r = await runCase(new Map([['chan-1', { sessionId: SID }]]), { channelId: 'chan-1' }, false);
  check('claudeChatKit.history=false returns nothing', r.ready === true && r.boundary === null && r.records.length === 0);

  // The restore bridge copies the record's thinking duration onto the block
  // under both names: ours (thinkingDurationMs, for the ccThinkLabel patch)
  // and the host's (durationMillis, which its fold builder sums to label the
  // collapsed row). Miss the second and a restored thinking-only fold says a
  // bare "Thinking" while the block inside it says "Thought for Ns".
  check('restored blocks carry the host duration field too',
    /_b\.thinkingDurationMs=_d;_b\.durationMillis=_d/.test(src));

  fs.rmSync(root, { recursive: true, force: true });
  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
