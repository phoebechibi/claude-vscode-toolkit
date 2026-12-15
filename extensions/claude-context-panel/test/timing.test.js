// Timing regression: the Response row must report how fast the model emitted,
// not how long a request took end to end. The difference is prompt processing,
// which on a long session dominates: a session that re-reads a 180K prompt on
// every request reads ~50 tok/s end to end and ~115 tok/s while the model is
// actually emitting. These fixtures encode both shapes so a future change that
// quietly goes back to `output / request time` fails here.
//
//   bash test/run.sh timing
const fs = require('fs');
const os = require('os');
const path = require('path');

const { newParseState, parseIncremental } = require('./.artifacts/scanner.js');

let fails = 0;
const check = (name, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!ok) fails++;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-panel-timing-'));
const PROMPT = 180000;

// One request: an api-request record, then the assistant record(s). `thinkMs`
// and `thinkTokens` are written only when the fixture wants a measured
// thinking interval; `padMs` is the fixed prompt-processing cost.
let seq = 0;
function request(file, { at, out, overheadMs, streamMs, thinkMs, thinkTokens }) {
  const id = 'req' + seq++;
  const lines = [];
  const start = at;
  lines.push({ type: 'api-request', id, timestamp: new Date(start).toISOString() });
  const rec = (offsetMs, blockIndex, content) => ({
    type: 'assistant',
    timestamp: new Date(start + offsetMs).toISOString(),
    requestRef: id,
    apiBlockIndex: blockIndex,
    message: {
      id: 'msg_' + id,
      model: 'test-model',
      stop_reason: 'tool_use',
      content,
      usage: {
        input_tokens: 0,
        cache_read_input_tokens: PROMPT,
        cache_creation_input_tokens: 0,
        output_tokens: out,
        output_tokens_details: { thinking_tokens: thinkTokens || 0 },
      },
    },
  });
  if (thinkMs) {
    const first = rec(overheadMs + thinkMs, 0, [{ type: 'thinking' }]);
    first.thinkingDurationMs = thinkMs;
    lines.push(first);
  }
  lines.push(rec(overheadMs + streamMs, thinkMs ? 1 : 0, [{ type: 'tool_use' }]));
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return start + overheadMs + streamMs;
}

const synth = path.join(dir, 'synth.jsonl');
fs.writeFileSync(synth, '');
// 40 requests: 180K prompt, ~10s of prompt processing, output varying enough
// that the regression can separate the fixed cost from the per-token cost. The
// model emits at 120 tok/s, so duration = 10s + out/120.
{
  let at = Date.parse('2026-01-01T00:00:00Z');
  for (let i = 0; i < 40; i++) {
    const out = 100 + i * 60;
    at = request(synth, {
      at,
      out,
      overheadMs: 10000,
      streamMs: Math.round((out / 120) * 1000),
    }) + 60000;
  }
}
const s = newParseState(synth);
parseIncremental(s);
const d = s.timing.decode;

check('long session reports a real decode rate', d.rate !== null && d.rate > 100, JSON.stringify(d));
check(
  'decode is not the end-to-end rate',
  d.rate !== null && d.rate > d.aggregateRate * 1.5,
  'decode=' + d.rate + ' end-to-end=' + d.aggregateRate.toFixed(1),
);
check('decode lands within 10% of the fixture rate', d.rate !== null && near(d.rate, 120, 12), String(d.rate));
check('the fixed per-request cost is recovered', near(d.overheadSec, 10, 1.5), String(d.overheadSec));
check('the fit names itself', d.source === 'fit', d.source);

// A session whose thinking blocks account for most of its output is measured
// directly from them, and that measurement wins over the fit.
const thinker = path.join(dir, 'thinker.jsonl');
fs.writeFileSync(thinker, '');
{
  let at = Date.parse('2026-02-01T00:00:00Z');
  for (let i = 0; i < 30; i++) {
    const out = 400 + i * 20;
    at = request(thinker, {
      at,
      out,
      overheadMs: 6000,
      streamMs: 3000,
      thinkMs: Math.round((out * 0.8 / 90) * 1000),
      thinkTokens: Math.round(out * 0.8),
    }) + 30000;
  }
}
const t = newParseState(thinker);
parseIncremental(t);
const td = t.timing.decode;
check('thinking measurement is preferred when it covers the output', td.source === 'thinking', td.source);
check('thinking rate is the blocks\' own rate', td.rate !== null && near(td.rate, 90, 6), String(td.rate));

// A single request has no rate worth showing: a decode estimate built from it
// would report ~1 tok/s for a prompt that simply took a while to arrive. The
// UI shows an em dash for an absent estimate rather than that number.
const lonely = path.join(dir, 'lonely.jsonl');
fs.writeFileSync(lonely, '');
request(lonely, { at: Date.parse('2026-03-01T00:00:00Z'), out: 2, overheadMs: 130000, streamMs: 10 });
const l = newParseState(lonely);
parseIncremental(l);
const ld = l.timing.decode;
check('a one-request session reports no decode estimate', ld.rate === null, JSON.stringify(ld));
check('…and still knows the end-to-end figure', ld.aggregateRate > 0, String(ld.aggregateRate));

// An idle session has nothing at all.
const emptyFile = path.join(dir, 'empty.jsonl');
fs.writeFileSync(emptyFile, '');
const e = newParseState(emptyFile);
parseIncremental(e);
check('an empty transcript has no rate', e.timing.decode.rate === null && e.timing.decode.source === 'none', e.timing.decode.source);

// A stalled request (a retry or a suspended machine that the transcript does
// not mark) must not drag the fitted rate down. Two of forty requests take ten
// times as long as their output warrants; the robust pass drops them.
const stalled = path.join(dir, 'stalled.jsonl');
fs.writeFileSync(stalled, '');
{
  let at = Date.parse('2026-04-01T00:00:00Z');
  for (let i = 0; i < 40; i++) {
    const out = 100 + i * 60;
    const stream = i < 2 ? 200000 : Math.round((out / 120) * 1000);
    at = request(stalled, { at, out, overheadMs: 10000, streamMs: stream }) + 60000;
  }
}
const st = newParseState(stalled);
parseIncremental(st);
const sd = st.timing.decode;
// The stalled pair is slow with no extra output, so the fit must not read it
// as "every request costs ~25% more" — which would have reported ~78 tok/s.
check('a stalled request does not drag the rate', sd.rate !== null && sd.rate >= 108, String(sd.rate));

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails === 0 ? '\nall timing checks passed' : '\n' + fails + ' timing check(s) failed');
process.exit(fails === 0 ? 0 : 1);
