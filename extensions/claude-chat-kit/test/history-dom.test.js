const fs = require('fs');
const vm = require('vm');

const RENDERER = require('path').join(__dirname, '..') + '/media/card-renderer.js';
const code = fs.readFileSync(RENDERER, 'utf8');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// ---- minimal DOM -----------------------------------------------------------
class Elem {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.attrs = {};
    this.dataset = {};
    this.handlers = {};
    this._text = '';
    this._classes = cls ? cls.split(/\s+/) : [];
    this._firstSet = false;
  }
  get firstChild() { return this.children[0] || null; }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  get classList() {
    const list = this._classes;
    return { contains: (c) => list.indexOf(c) >= 0, add: (c) => { if (list.indexOf(c) < 0) list.push(c); } };
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
}

function matches(node, sel) {
  if (!node || node.tagName === undefined) return false;
  if (sel[0] === '#') return false;
  if (sel.indexOf('.') === 0) return node._classes.indexOf(sel.slice(1)) >= 0;
  if (sel.indexOf('[') === 0) {
    const body = sel.slice(1, -1);
    const star = body.indexOf('*=');
    if (star >= 0) {
      const v = body.slice(star + 2).replace(/^"|"$/g, '');
      return node._classes.some((c) => c.indexOf(v) === 0);
    }
    const eq = body.indexOf('=');
    if (eq < 0) return body in node.attrs || body in node.dataset;
    const k = body.slice(0, eq);
    const v = body.slice(eq + 1).replace(/^"|"$/g, '');
    return node.attrs[k] === v;
  }
  // tag[.class] combos such as code.language-changed-files
  const dot = sel.indexOf('.');
  if (dot > 0) {
    const tag = sel.slice(0, dot).toUpperCase();
    const cls = sel.slice(dot + 1);
    return node.tagName === tag && node._classes.indexOf(cls) >= 0;
  }
  return node.tagName === sel.toUpperCase();
}

function walk(root, pred, out = []) {
  if (pred(root)) out.push(root);
  for (const c of root.children) walk(c, pred, out);
  return out;
}

function makeDocument() {
  const body = new Elem('body');
  return {
    readyState: 'complete',
    body,
    createElement: (t) => new Elem(t),
    createElementNS: (ns, t) => new Elem(t),
    addEventListener: () => {},
    querySelectorAll: (sel) => walk(body, (n) => matches(n, sel)),
    querySelector: (sel) => walk(body, (n) => matches(n, sel))[0] || null,
  };
}

// ---- scenario builder ------------------------------------------------------
function scenario(opts) {
  const o = opts || {};
  const document = makeDocument();
  const container = new Elem('div', 'messagesContainer_abc123');
  document.body.appendChild(container);
  container.scrollHeight = 900;
  container.clientHeight = 600;
  container.scrollTop = o.scrollTop === undefined ? 300 : o.scrollTop;
  const asst = o.asst === undefined ? 1 : o.asst;
  const user = o.user === undefined ? 1 : o.user;
  for (let i = 0; i < user; i++) {
    const d = new Elem('div');
    d.setAttribute('data-testid', 'user-message');
    d.setAttribute('data-transcript-message', '');
    container.appendChild(d);
  }
  for (let i = 0; i < asst; i++) {
    const d = new Elem('div');
    d.setAttribute('data-testid', 'assistant-message');
    d.setAttribute('data-transcript-message', '');
    container.appendChild(d);
  }

  const timers = { timeouts: [], intervals: [] };
  const calls = { history: 0 };
  const responses = (o.responses || []).slice();
  const defaultRes = {
    ready: true,
    boundary: { count: 4, truncated: false },
    records: [
      { type: 'user', uuid: 'old-1', timestamp: '2026-10-01T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'old question' }] } },
      { type: 'assistant', uuid: 'old-2', timestamp: '2026-10-01T10:01:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'old answer\n```js\nconst x = 1\n```' }] } },
    ],
  };
  const window = {
    __ccCfCardInstalled: false,
    __ccChannelId: 'chan-a',
    __ccHistory: () => {
      calls.history++;
      const r = responses.length ? responses.shift() : defaultRes;
      return Promise.resolve(r);
    },
  };
  const sandbox = {
    window,
    document,
    setTimeout: (f, ms) => { timers.timeouts.push({ f, ms }); return timers.timeouts.length; },
    setInterval: (f, ms) => { timers.intervals.push({ f, ms }); return timers.intervals.length; },
    MutationObserver: class { observe() {} },
    console,
    Date,
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    RegExp,
    Promise,
    parseInt,
    isNaN,
  };
  if (o.noBridge) window.__ccHistory = undefined;
  if (o.state !== undefined) window.__ccHistState = o.state;
  if (o.more !== undefined) window.__ccHistMore = o.more;
  if (o.session !== undefined) window.__ccSession = o.session;
  window.document = document;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { document, container, window, timers, calls, sandbox, find: (pred) => walk(container, pred) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const blockIn = (ctx) => walk(ctx.container, (n) => n.attrs && n.attrs['data-ccf-history'] === '1')[0];
const headerOf = (block) => block.children[0];
const bodyOf = (block) => block.children[1];

(async () => {
  // ---- happy path ---------------------------------------------------------
  let ctx = scenario({ state: 'error' });
  await tick();
  const block = blockIn(ctx);
  check('block is mounted', !!block);
  check('pinned scroll lands on the newest turn', ctx.container.scrollTop === 900, String(ctx.container.scrollTop));
  check('block sits above the first visible message',
    ctx.container.children[0] === block, ctx.container.children.map((c) => c.attrs['data-ccf-history'] || c.tagName).join(','));
  check('header states the lost message count',
    /Earlier conversation · 4 messages before compaction/.test(headerOf(block).textContent), headerOf(block).textContent);
  check('body starts collapsed', bodyOf(block).style.display === 'none');
  check('collapsed header is not expanded', headerOf(block).attrs['aria-expanded'] === 'false');

  const rows = block.children[1].children;
  check('one row per restored message', rows.length === 2, String(rows.length));
  check('user row is labelled You', /^You/.test(rows[0].textContent), rows[0].textContent.slice(0, 40));
  check('user row keeps the prompt', /old question/.test(rows[0].textContent));
  check('assistant row keeps the answer', /old answer/.test(rows[1].textContent));
  const pres = ctx.find((n) => n.tagName === 'PRE');
  check('fenced code becomes a pre block', pres.length === 1, String(pres.length));
  check('fence content is unlabelled and intact',
    pres.length && pres[0].children[0].textContent === 'const x = 1\n' || (pres[0] && pres[0].textContent.trim() === 'const x = 1'),
    pres[0] && JSON.stringify(pres[0].textContent));

  headerOf(block).dispatch('click');
  check('header click expands the body', bodyOf(block).style.display === 'block');
  check('expanded header reports it', headerOf(block).attrs['aria-expanded'] === 'true');
  check('chevron turns', headerOf(block).children[0].style.transform === 'rotate(90deg)');
  headerOf(block).dispatch('click');
  check('second click collapses again', bodyOf(block).style.display === 'none');

  // ---- a reader scrolled up is left where they were ------------------------
  ctx = scenario({ state: 'error', scrollTop: 0 });
  await tick();
  check('scrolled-up reader is not moved', ctx.container.scrollTop === 0, String(ctx.container.scrollTop));

  // ---- restored tool calls -------------------------------------------------
  ctx = scenario({
    state: 'error',
    responses: [{
      ready: true,
      boundary: { count: 6, truncated: false },
      records: [
        { type: 'user', uuid: 'u1', timestamp: '2026-10-01T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'fix the file' }] } },
        { type: 'assistant', uuid: 'a1', timestamp: '2026-10-01T10:01:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] }, tools: [{ name: 'Read', detail: 'src/a.ts' }, { name: 'Edit', detail: 'src/a.ts' }] },
      ],
    }],
  });
  await tick();
  const toolBlock = blockIn(ctx);
  headerOf(toolBlock).dispatch('click');
  const toolLines = walk(toolBlock, (n) => n.tagName === 'DIV' && n.children.length === 2 &&
    n.children[0] && n.children[0].textContent === 'Read' || (n.children && n.children[0] && n.children[0].textContent === 'Edit' && n.children.length === 2));
  check('restored turns list the tools they used', toolLines.length === 2, String(toolLines.length));
  check('tool rows show the tool name and its target',
    toolLines[0] && toolLines[0].children[0].textContent === 'Read' &&
    toolLines[0].children[1].textContent === 'src/a.ts',
    toolLines[0] && [toolLines[0].children[0].textContent, toolLines[0].children[1].textContent].join('|'));
  check('tool rows are visually secondary',
    toolLines[0] && Boolean(toolLines[0].style.borderLeft) &&
    Boolean(toolLines[0].style.fontFamily),
    toolLines[0] && JSON.stringify(toolLines[0].style).slice(0, 80));

  // ---- records this block cannot draw --------------------------------------
  ctx = scenario({
    state: 'error',
    responses: [{
      ready: true,
      boundary: { count: 4, truncated: false },
      records: [
        { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'ship it' }] } },
        { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'weighing options' }] } },
        { type: 'user', uuid: 'a1-tool', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok' }] }] } },
        { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'shipped' }] } },
      ],
    }],
  });
  await tick();
  const thinBlock = blockIn(ctx);
  headerOf(thinBlock).dispatch('click');
  check('thought-only turns and tool companions add no rows',
    bodyOf(thinBlock).children.length === 2, String(bodyOf(thinBlock).children.length));
  check('the drawn rows are the two visible turns',
    /ship it/.test(bodyOf(thinBlock).children[0].textContent) && /shipped/.test(bodyOf(thinBlock).children[1].textContent),
    bodyOf(thinBlock).children.map((c) => c.textContent.slice(0, 20)).join('|'));

  // ---- loading the rest of the history on demand ---------------------------
  let loaded = 0;
  const fakeSession = { loadFromServer: () => { loaded++; return Promise.resolve(); } };
  ctx = scenario({ state: 'injected', more: true, session: fakeSession });
  await tick();
  const earlier = ctx.find((n) => n.attrs && n.attrs['data-ccf-earlier'] === '1')[0];
  check('a splice that left turns behind offers to load them', !!earlier,
    earlier ? earlier.textContent : 'missing');
  check('the offer sits above the transcript',
    earlier && ctx.container.children[0] === earlier,
    ctx.container.children.map((c) => c.tagName).join(','));
  check('the offer is centred, not flush left',
    earlier.style.alignSelf === 'center' && /auto/.test(String(earlier.style.margin)),
    JSON.stringify({ alignSelf: earlier.style.alignSelf, margin: earlier.style.margin }));
  // The reader opens a long session at the bottom; a bar in flow at the top of
  // the transcript is thousands of pixels above the viewport. It must stick to
  // the top of the scroller, or the offer reads as missing.
  check('the offer sticks to the top of the scroller while the reader is away from it',
    earlier.style.position === 'sticky' && earlier.style.top,
    JSON.stringify({ position: earlier.style.position, top: earlier.style.top }));
  earlier.dispatch('click');
  check('clicking it asks for the next page', ctx.window.__ccHistPage === 2, String(ctx.window.__ccHistPage));
  check('and reloads the session transcript', loaded === 1, String(loaded));
  check('the offer disappears while the page loads', ctx.window.__ccHistMore === false);
  check('the offer shows it is fetching, and ignores a second click',
    /Loading earlier turns/.test(earlier.textContent) && earlier.__ccfBusy === true &&
      (earlier.dispatch('click'), loaded === 1),
    earlier.textContent);

  ctx = scenario({ state: 'injected', more: false, session: fakeSession });
  await tick();
  check('nothing left to load means no offer',
    !ctx.find((n) => n.attrs && n.attrs['data-ccf-earlier'] === '1').length);

  // ---- nothing to restore --------------------------------------------------
  ctx = scenario({ state: 'error', responses: [{ ready: true, boundary: null, records: [] }] });
  await tick();
  check('no boundary: no block', !blockIn(ctx));

  ctx = scenario({ state: 'injected', responses: [{ ready: true, boundary: { count: 2 }, records: [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'x' }] } }] }] });
  await tick();
  check('a successful splice means no block', !blockIn(ctx));

  ctx = scenario({ state: 'none', responses: [{ ready: true, boundary: { count: 2 }, records: [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'x' }] } }] }] });
  await tick();
  check('nothing to splice means no block', !blockIn(ctx));

  // ---- retry while the channel id is unknown -------------------------------
  ctx = scenario({ state: 'error', responses: [{ ready: false, records: [] }, { ready: true, boundary: { count: 4 }, records: [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'later' }] } }] }] });
  await tick();
  check('not-ready response mounts nothing yet', !blockIn(ctx));
  check('not-ready schedules a retry', ctx.timers.timeouts.length === 1, String(ctx.timers.timeouts.length));
  ctx.timers.timeouts.shift().f();
  await tick();
  check('retry merges the history once the channel resolves', !!blockIn(ctx) && /later/.test(blockIn(ctx).textContent));

  // ---- host without the bridge --------------------------------------------
  ctx = scenario({ state: 'error', noBridge: true });
  await tick();
  check('missing bridge is silent', !blockIn(ctx), String(ctx.calls.history));

  // ---- a different session replaces the block ------------------------------
  ctx = scenario({ state: 'error' });
  await tick();
  ctx.timers.intervals[0].f(); // let the interval record the starting channel
  await tick();
  const first = blockIn(ctx);
  ctx.window.__ccChannelId = 'chan-b';
  ctx.timers.intervals[0].f();
  await tick();
  const second = blockIn(ctx);
  check('channel switch re-renders the block', !!second && second !== first,
    JSON.stringify({ second: !!second, calls: ctx.calls.history, kids: ctx.container.children.length }));
  check('only one history block survives', walk(ctx.container, (n) => n.attrs && n.attrs['data-ccf-history'] === '1').length === 1);

  // ---- React wiping the node ----------------------------------------------
  ctx = scenario({ state: 'error' });
  await tick();
  const mounted = blockIn(ctx);
  ctx.container.removeChild(mounted);
  ctx.timers.intervals[0].f();
  await tick();
  check('wiped block is re-mounted', !!blockIn(ctx) && blockIn(ctx) !== mounted);

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
