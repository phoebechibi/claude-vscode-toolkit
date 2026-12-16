// Timing regression: the Response row must report how fast the model emitted,
// not how long a request took end to end. The difference is prompt processing,
// which on a long session dominates: a session that re-reads a 180K prompt on
// every request reads ~50 tok/s end to end and ~115 tok/s while the model is
// actually emitting. These fixtures encode both shapes so a future change that
// quietly goes back to `output / request time` fails here.
//
// The live figures (Latest Rate, Recent (10)) come only from requests that
// timed their own thinking. A per-request correction fitted from prompt size
// was implemented and removed: on real sessions it explained seconds of the
// request that were not prefill at all, and no fixture could tell the two
// apart. These tests pin the live figures to the measured intervals.
//
//   bash test/run.sh timing
const fs = require('fs');
const os = require('os');
const path = require('path');

const { newParseState, parseIncremental, setRatedSpeeds } = require('./.artifacts/scanner.js');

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
function request(file, { at, out, overheadMs, streamMs, thinkMs, thinkTokens, prompt, model }) {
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
      model: model || 'test-model',
      stop_reason: 'tool_use',
      content,
      usage: {
        input_tokens: 0,
        cache_read_input_tokens: prompt === undefined ? PROMPT : prompt,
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
check(
  'an empty transcript has no rate',
  e.timing.decode.rate === null && e.timing.decode.source === 'none',
  e.timing.decode.source,
);

// A stalled request (a retry or a suspended machine that the transcript does
// not mark) must not drag the fitted rate down. Two of forty requests take ten
// times as long as their output warrants; the cost-ordered trim drops them.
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
check('a stalled request does not drag the rate', sd.rate !== null && sd.rate >= 108, String(sd.rate));

// A session whose context grows, with thinking recorded on every request. The
// live figures read the thinking intervals directly and so follow the model's
// real speed, while the session figure fits the whole history.
const growing = path.join(dir, 'growing.jsonl');
fs.writeFileSync(growing, '');
{
  const RATE = 150;
  let at = Date.parse('2026-05-01T00:00:00Z');
  for (let i = 0; i < 40; i++) {
    const out = 200 + ((i * 7) % 11) * 180;
    const thinkTokens = Math.round(out * 0.7);
    at =
      request(growing, {
        at,
        out,
        prompt: 20000 + i * 4600,
        overheadMs: 4000,
        streamMs: Math.round((out / RATE) * 1000),
        thinkMs: Math.round((thinkTokens / RATE) * 1000),
        thinkTokens,
      }) + 60000;
  }
}
const g = newParseState(growing);
parseIncremental(g);
const gd = g.timing.decode;
check(
  'the newest request reports its measured rate',
  gd.latestRate !== null && near(gd.latestRate, 150, 5),
  String(gd.latestRate),
);
check(
  'the window pools the recent requests',
  gd.windowRate !== null && near(gd.windowRate, 150, 10) && gd.windowSamples === 10,
  'window=' + gd.windowRate + ' samples=' + gd.windowSamples + ' out=' + gd.windowEndToEnd,
);

// A slowdown partway through: the live figures must follow it while the
// session figure stays where the history puts it. This is the case the whole
// change exists for — an agentic session that gets throttled.
const throttled = path.join(dir, 'throttled.jsonl');
fs.writeFileSync(throttled, '');
{
  let at = Date.parse('2026-06-01T00:00:00Z');
  for (let i = 0; i < 40; i++) {
    const out = 200 + ((i * 5) % 9) * 260;
    const rate = i < 30 ? 200 : 40; // throttled for the last ten requests
    const thinkTokens = Math.round(out * 0.7);
    at =
      request(throttled, {
        at,
        out,
        overheadMs: 4000,
        streamMs: Math.round((out / rate) * 1000),
        thinkMs: Math.round((thinkTokens / rate) * 1000),
        thinkTokens,
      }) + 60000;
  }
}
const th = newParseState(throttled);
parseIncremental(th);
const thd = th.timing.decode;
check(
  'the window follows a real slowdown',
  thd.windowRate !== null && near(thd.windowRate, 40, 6),
  String(thd.windowRate),
);
check(
  'the latest figure follows it too',
  thd.latestRate !== null && near(thd.latestRate, 40, 6),
  String(thd.latestRate),
);
// The session figure is a fit over all 40 requests, so it lands between the
// two speeds — the point is that it does not follow the throttle down.
check(
  '…while the session figure stays with the history',
  thd.rate !== null && thd.rate > thd.windowRate * 1.8,
  'session=' + thd.rate + ' window=' + thd.windowRate,
);

// A session that never records thinking time gets no live rate at all: the
// transcript is not enough to measure one request's decode time, and a
// corrected guess was tried and rejected.
const noThink = path.join(dir, 'nothink.jsonl');
fs.writeFileSync(noThink, '');
{
  let at = Date.parse('2026-06-15T00:00:00Z');
  for (let i = 0; i < 30; i++) {
    at = request(noThink, { at, out: 600 + i * 20, overheadMs: 5000, streamMs: 4000 }) + 60000;
  }
}
const nt = newParseState(noThink);
parseIncremental(nt);
const ntd = nt.timing.decode;
// With nothing measured, the newest request's end-to-end rate is shown and
// labelled as such — an honest floor, not a decode figure.
check(
  'no thinking time leaves only an end-to-end figure',
  ntd.latestRate !== null && ntd.latestEndToEnd === true,
  JSON.stringify({ rate: ntd.latestRate, e2e: ntd.latestEndToEnd }),
);
// The window still answers "how fast is it going" with the same requests' end
// to end rate, marked as such by a zero thinking sample count.
check(
  '…and the window falls back to end to end',
  ntd.windowRate !== null && ntd.windowSamples === 0,
  'window=' + ntd.windowRate + ' samples=' + ntd.windowSamples,
);
check('…while the session fit still works', ntd.rate !== null, String(ntd.rate));

// Too little output to separate from prefill: the live figures must decline to
// guess rather than printing a rate for a prompt that simply took a while.
const tiny = path.join(dir, 'tiny.jsonl');
fs.writeFileSync(tiny, '');
{
  let at = Date.parse('2026-07-01T00:00:00Z');
  for (let i = 0; i < 30; i++) {
    at = request(tiny, { at, out: 5, overheadMs: 20000, streamMs: 200 }) + 60000;
  }
}
const ti = newParseState(tiny);
parseIncremental(ti);
const tid = ti.timing.decode;
check(
  'a session of tiny replies gets no decode estimate for the newest request',
  tid.latestRate === null || tid.latestEndToEnd,
  JSON.stringify({ latest: tid.latestRate, e2e: tid.latestEndToEnd }),
);
check('…and no window', tid.windowRate === null, String(tid.windowRate));

// A provider that buffers streamed deltas records a collapsed thinking span:
// the newest requests carry real thinking_tokens but a thinkingDurationMs of a
// couple of hundred milliseconds, which reads as thousands of tokens per
// second. The live figures must skip those timers instead of quoting them,
// falling back to the newest request that measured a believable interval.
const bursty = path.join(dir, 'bursty.jsonl');
fs.writeFileSync(bursty, '');
{
  const RATE = 100;
  let at = Date.parse('2026-08-01T00:00:00Z');
  for (let i = 0; i < 30; i++) {
    const out = 400 + i * 20;
    const thinkTokens = Math.round(out * 0.8);
    const collapsed = i >= 27; // last three timers arrive in a burst
    at =
      request(bursty, {
        at,
        out,
        overheadMs: 4000,
        streamMs: Math.round((out / RATE) * 1000),
        thinkMs: collapsed ? 200 : Math.round((thinkTokens / RATE) * 1000),
        thinkTokens,
      }) + 60000;
  }
}
const bu = newParseState(bursty);
parseIncremental(bu);
const bud = bu.timing.decode;
check(
  'a collapsed thinking timer is not quoted as the newest rate',
  bud.latestRate !== null && near(bud.latestRate, 100, 8),
  String(bud.latestRate),
);
check(
  '…nor pooled into the window',
  bud.windowRate !== null && near(bud.windowRate, 100, 8),
  'window=' + bud.windowRate + ' samples=' + bud.windowSamples,
);
check(
  '…nor into the session measurement',
  bud.rate !== null && near(bud.rate, 100, 8) && bud.source === 'thinking',
  bud.source + ' ' + bud.rate,
);

// A router's usage can count a stream higher than the model's own rating: the
// API tokenizer and the model's tokenizer are not the same unit. The displayed
// rate must be capped at the rating the user configured for that model, the
// cap marked so the tooltip can explain it, and a different model with its own
// rating must get its own cap — this is a setting, not a hard-coded table.
const rated = path.join(dir, 'rated.jsonl');
fs.writeFileSync(rated, '');
{
  const RATE = 300; // measured, above the model's rated 220
  let at = Date.parse('2026-09-01T00:00:00Z');
  for (let i = 0; i < 30; i++) {
    const out = 400 + i * 20;
    const thinkTokens = Math.round(out * 0.8);
    at =
      request(rated, {
        at,
        out,
        overheadMs: 4000,
        streamMs: Math.round((out / RATE) * 1000),
        thinkMs: Math.round((thinkTokens / RATE) * 1000),
        thinkTokens,
        model: 'deepseek-v4.1-flash',
      }) + 60000;
  }
}
setRatedSpeeds({ 'deepseek-v4.1-flash': 220 });
const ra = newParseState(rated);
parseIncremental(ra);
const rad = ra.timing.decode;
check(
  'a rate above the configured rating is capped',
  rad.rate !== null && rad.rate <= 220 && rad.rateCapped === true && rad.rateCeiling === 220,
  JSON.stringify({ rate: rad.rate, ceiling: rad.rateCeiling, capped: rad.rateCapped }),
);
check(
  '…and the live figures are capped too',
  rad.latestRate !== null && rad.latestRate <= 220 && rad.windowRate !== null && rad.windowRate <= 220,
  'latest=' + rad.latestRate + ' window=' + rad.windowRate,
);
// Switching models needs a settings line, not a code change: the same fixture
// under a different id must not inherit deepseek's cap, and a rating for that
// id must apply instead.
check(
  'a model without a rating is left alone',
  d.rateCapped === false && d.rateCeiling === null,
  JSON.stringify({ rate: d.rate, ceiling: d.rateCeiling, capped: d.rateCapped }),
);
setRatedSpeeds({ 'test-model': 90 });
const re = newParseState(synth);
parseIncremental(re);
check(
  'another model gets its own rating',
  re.timing.decode.rateCeiling === 90 && re.timing.decode.rateCapped === true,
  JSON.stringify({ rate: re.timing.decode.rate, ceiling: re.timing.decode.rateCeiling }),
);
setRatedSpeeds({});

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails === 0 ? '\nall timing checks passed' : '\n' + fails + ' timing check(s) failed');
process.exit(fails === 0 ? 0 : 1);
