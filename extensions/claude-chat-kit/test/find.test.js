// Find in conversation: the bar, the match state machine and the highlights.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RENDERER = path.join(__dirname, '..', 'media', 'card-renderer.js');
const code = fs.readFileSync(RENDERER, 'utf8');

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

// ---- DOM -------------------------------------------------------------------
class Text {
  constructor(v) { this.nodeType = 3; this.nodeValue = String(v); this.parentNode = null; }
  get textContent() { return this.nodeValue; }
}

class Elem {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.childNodes = [];
    this.parentNode = null;
    this.className = cls || '';
    this.attrs = {};
    this.style = {};
    this.handlers = {};
    this._own = '';
    this.value = '';
    this.tabIndex = -1;
    this.offsetWidth = 0;
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get parentElement() { return this.parentNode; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); c.parentNode = null; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c);
    else this.childNodes.splice(i, 0, c);
    return c;
  }
  hasAttribute(k) { return k in this.attrs; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    if (!e.target) e.target = this;
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  focus() { this.focused = true; }
  select() {}
  click() { this.dispatch('click', {}); }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const sibs = this.parentNode.childNodes.filter((c) => c.nodeType === 1);
    return sibs[sibs.indexOf(this) + 1] || null;
  }
  getBoundingClientRect() {
    return { top: this.top || 0, left: this.left || 0, width: this.w || 500, height: this.h || 600,
      bottom: (this.top || 0) + (this.h || 600), right: (this.left || 0) + (this.w || 500) };
  }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (n.nodeType === 1 && match(n, sel)) return n;
    return null;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const parts = sel.split(/\s+/);
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        if (chain(c, parts)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  set textContent(v) { this.childNodes = []; this._own = String(v); }
  get textContent() {
    return this._own + this.childNodes.map((c) => c.textContent).join('');
  }
}

const cache = new Map();
function atom(sel) {
  if (cache.has(sel)) return cache.get(sel);
  const m = /^(\*|[a-zA-Z][\w-]*)?(.*)$/.exec(sel);
  const tag = m[1] && m[1] !== '*' ? m[1].toUpperCase() : null;
  const tests = [];
  const re = /\.([\w-]+)|\[([\w-]+)(?:(\*?)=("([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  let x;
  while ((x = re.exec(m[2]))) {
    if (x[1]) {
      const cls = x[1];
      tests.push((n) => String(n.className).split(/\s+/).indexOf(cls) >= 0);
    } else {
      const attr = x[2];
      const star = x[3] === '*';
      const want = x[5] !== undefined ? x[5] : x[6] !== undefined ? x[6] : x[7];
      if (star) tests.push((n) => String(value(n, attr) || '').indexOf(want) >= 0);
      else if (want === undefined) tests.push((n) => value(n, attr) !== null);
      else tests.push((n) => value(n, attr) === want);
    }
  }
  const fn = (n) => n && n.nodeType === 1 && (!tag || n.tagName === tag) && tests.every((t) => t(n));
  cache.set(sel, fn);
  return fn;
}
const value = (n, attr) => (attr === 'class' ? n.className : attr in n.attrs ? n.attrs[attr] : null);
const match = (n, sel) => atom(sel)(n);
// What the browser would report: an inline display:none ancestor means no box.
function laidOut(node) {
  for (let n = node; n && n !== null; n = n.parentNode) {
    if (n.nodeType === 1 && n.style && n.style.display === 'none') return false;
  }
  return true;
}
function chain(n, parts) {
  if (!atom(parts[parts.length - 1])(n)) return false;
  let i = parts.length - 2;
  let p = n.parentNode;
  while (i >= 0 && p) {
    if (p.nodeType === 1 && atom(parts[i])(p)) i--;
    p = p.parentNode;
  }
  return i < 0;
}

// ---- fixture ---------------------------------------------------------------
function scenario() {
  const body = new Elem('body');
  const head = new Elem('head');
  const box = new Elem('div', 'messagesContainer_abc');
  box.clientHeight = 600;
  box.scrollTop = 0;
  body.appendChild(box);
  const row = (text) => {
    const d = new Elem('div', 'message_abc');
    d.setAttribute('data-transcript-message', '1');
    const p = new Elem('p');
    p.appendChild(new Text(text));
    d.appendChild(p);
    box.appendChild(d);
    return d;
  };
  row('the quick brown fox');
  row('brown fox jumps over');

  const docHandlers = {};
  const highlights = new Map();
  class Highlight {
    constructor() { this.ranges = []; }
    add(r) { this.ranges.push(r); }
  }
  const ranges = [];
  const document = {
    readyState: 'complete',
    body,
    head,
    documentElement: head,
    createElement: (t) => new Elem(t),
    createElementNS: (ns, t) => new Elem(t),
    getElementById: () => null,
    addEventListener: (t, f) => { (docHandlers[t] = docHandlers[t] || []).push(f); },
    removeEventListener: () => {},
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    createRange: () => {
      const r = { start: null, end: null, setStart(n, o) { this.start = [n, o]; }, setEnd(n, o) { this.end = [n, o]; },
        getClientRects() { return laidOut(this.start && this.start[0]) ? [{ top: 300, bottom: 312 }] : []; },
        // Offset stands in for line position, so two hits in one message are
        // at different heights the way real lines are.
        getBoundingClientRect() {
          const top = 300 + (this.start && this.start[1] ? this.start[1] : 0);
          return { top, bottom: top + 12, left: 0, right: 40 };
        } };
      ranges.push(r);
      return r;
    },
  };
  const window = {
    __ccCfCardInstalled: false,
    innerWidth: 800,
    innerHeight: 900,
    addEventListener: () => {},
    getComputedStyle: (n) => ({ display: (n && n.style && n.style.display) || 'block' }),
    CSS: { highlights: { set: (k, v) => highlights.set(k, v), delete: (k) => highlights.delete(k) } },
  };
  const sandbox = {
    window, document, console,
    CSS: window.CSS,
    Highlight,
    setTimeout: (f) => { f(); return 1; },
    clearTimeout: () => {},
    setInterval: () => 0,
    MutationObserver: class { observe() {} },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const fire = (t, ev) => { for (const f of (docHandlers[t] || []).slice()) f(ev); };
  return { body, box, window, highlights, find: sandbox.window.__ccfFind, fire, ranges };
}

const barOf = (ctx) => ctx.body.childNodes.find((c) => c.nodeType === 1 && c.hasAttribute('data-ccf-find'));
const countOf = (ctx) => barOf(ctx).childNodes.find((c) => c.className === 'ccf-find-count').textContent;
const inputOf = (ctx) => barOf(ctx).childNodes.find((c) => c.tagName === 'INPUT');
function type(ctx, text) {
  const input = inputOf(ctx);
  input.value = text;
  input.dispatch('input', { target: input });
}

(async () => {
  const ctx = scenario();
  check('nothing is added to the page until it is used', !barOf(ctx));

  // ---- ⌘F opens it --------------------------------------------------------
  ctx.fire('keydown', { key: 'f', metaKey: true });
  const bar = barOf(ctx);
  check('⌘F opens the bar',
    !!bar && bar.getAttribute('data-ccf-on') === '1' && ctx.find.state.open === true,
    bar && bar.getAttribute('data-ccf-on'));
  check('the bar starts empty', countOf(ctx) === '0/0', countOf(ctx));

  // ---- typing finds every hit, case-insensitively -------------------------
  type(ctx, 'BROWN');
  check('both rows match', ctx.find.state.matches.length === 2, String(ctx.find.state.matches.length));
  check('the count starts on the first hit', countOf(ctx) === '1/2', countOf(ctx));
  const all = ctx.highlights.get('ccf-find');
  const cur = ctx.highlights.get('ccf-find-current');
  check('the other hit is highlighted, the current one separately',
    all && all.ranges.length === 1 && cur && cur.ranges.length === 1,
    (all && all.ranges.length) + ' + ' + (cur && cur.ranges.length));

  // ---- an IME owns the keys until it commits -----------------------------
  // Enter commits a pinyin composition. Swallowing it left "zhong'wen" in the
  // box, searched for that, and made every Chinese query look like no match.
  const input = inputOf(ctx);
  input.dispatch('compositionstart', {});
  type(ctx, "zhong'wen");
  check('a composition in progress is not searched', ctx.find.state.query === 'BROWN',
    String(ctx.find.state.query));
  input.dispatch('keydown', { key: 'Enter', isComposing: true });
  check('Enter during composition does not step the match',
    ctx.find.state.index === 0, String(ctx.find.state.index));
  input.dispatch('keydown', { key: 'Escape', isComposing: true });
  check('Escape during composition leaves the bar open', ctx.find.state.open === true);
  input.value = 'BROWN';
  input.dispatch('compositionend', {});
  check('the committed text is searched', ctx.find.state.matches.length === 2,
    String(ctx.find.state.matches.length));

  // ---- next / previous ----------------------------------------------------
  const buttons = bar.childNodes.filter((c) => c.tagName === 'BUTTON');
  const next = buttons.find((b) => b.textContent === '↓');
  const prev = buttons.find((b) => b.textContent === '↑');
  next.dispatch('click');
  check('next moves to the second hit', ctx.find.state.index === 1 && countOf(ctx) === '2/2', countOf(ctx));
  next.dispatch('click');
  check('next wraps around', ctx.find.state.index === 0 && countOf(ctx) === '1/2', countOf(ctx));
  prev.dispatch('click');
  check('previous wraps back', ctx.find.state.index === 1 && countOf(ctx) === '2/2', countOf(ctx));
  inputOf(ctx).dispatch('keydown', { key: 'Enter', shiftKey: true });
  check('shift+Enter goes backwards', ctx.find.state.index === 0, String(ctx.find.state.index));

  // ---- a background re-search keeps the hit the reader stepped to ---------
  // The transcript grows while the bar is open, so the same query is re-run
  // behind the reader; it must not drag them back to the first hit.
  next.dispatch('click');
  check('next from the first hit reaches the second',
    ctx.find.state.index === 1 && countOf(ctx) === '2/2', countOf(ctx));
  ctx.find.run(inputOf(ctx).value);
  check('re-running the same query keeps the second hit selected',
    ctx.find.state.index === 1 && countOf(ctx) === '2/2', countOf(ctx));
  const cur2 = ctx.highlights.get('ccf-find-current');
  check('and the current highlight still marks that hit',
    !!cur2 && cur2.ranges.length === 1, cur2 && String(cur2.ranges.length));
  next.dispatch('click');
  ctx.find.run(inputOf(ctx).value);
  check('wrapping back to the first also survives a re-run',
    ctx.find.state.index === 0 && countOf(ctx) === '1/2', countOf(ctx));

  // ---- no hits ------------------------------------------------------------
  type(ctx, 'zebra');
  check('a miss reports zero and paints nothing',
    countOf(ctx) === '0/0' && !ctx.highlights.has('ccf-find-current'),
    countOf(ctx));

  // ---- the composer is not searched --------------------------------------
  const composer = new Elem('div', 'messageInput_abc');
  composer.setAttribute('contenteditable', 'true');
  composer.appendChild(new Text('brown draft'));
  ctx.body.appendChild(composer);
  type(ctx, 'brown');
  check('text being typed in the composer is not a match', ctx.find.state.matches.length === 2,
    String(ctx.find.state.matches.length));
  check('a new query starts again from the first hit', countOf(ctx) === '1/2', countOf(ctx));

  // ---- Escape closes, highlights go away ----------------------------------
  ctx.fire('keydown', { key: 'Escape' });
  check('Escape closes the bar and clears the marks',
    bar.getAttribute('data-ccf-on') === '0' && ctx.find.state.open === false &&
    !ctx.highlights.has('ccf-find') && !ctx.highlights.has('ccf-find-current'),
    bar.getAttribute('data-ccf-on'));

  // ---- a fresh search after reopening ------------------------------------
  ctx.fire('keydown', { key: 'f', ctrlKey: true });
  check('Ctrl+F opens it too', bar.getAttribute('data-ccf-on') === '1');
  type(ctx, 'fox');
  check('reopening and searching works', ctx.find.state.matches.length === 2 && countOf(ctx) === '1/2',
    countOf(ctx));

  // ---- two hits in one message still move ---------------------------------
  const pair = new Elem('div', 'message_abc');
  pair.setAttribute('data-transcript-message', '1');
  const pairText = new Text('pairmarker first, pairmarker second');
  pair.appendChild(pairText);
  ctx.box.appendChild(pair);
  type(ctx, 'pairmarker');
  const first = ctx.box.scrollTop;
  check('the first of two hits in one message is parked in view',
    ctx.find.state.index === 0 && countOf(ctx) === '1/2 · 2 here', countOf(ctx));
  inputOf(ctx).dispatch('keydown', { key: 'Enter' });
  check('stepping to the second hit in the same message moves the view',
    ctx.find.state.index === 1 && ctx.box.scrollTop !== first &&
    countOf(ctx) === '2/2 · 2 here',
    countOf(ctx) + ' scroll ' + first + ' → ' + ctx.box.scrollTop);

  // ---- a hit inside collapsed content is opened on the way to it ----------
  // Otherwise the jump lands on a row whose text is not rendered: the mark is
  // painted, the reader sees nothing.
  const details = new Elem('details');
  details.open = false;
  const summary = new Elem('summary');
  summary.appendChild(new Text('Thought for 3s'));
  const thinking = new Elem('div', 'thinkingContent_abc');
  thinking.appendChild(new Text('deepthought marker'));
  details.appendChild(summary);
  details.appendChild(thinking);
  ctx.box.appendChild(details);

  const toolRoot = new Elem('div', 'root_abc');
  toolRoot.setAttribute('data-ccf-tool', '0');
  const toolSummary = new Elem('div', 'toolSummary_abc');
  toolSummary.appendChild(new Text('Read'));
  const toolBody = new Elem('div', 'toolBody_abc');
  toolBody.appendChild(new Text('toolmarker inside the output'));
  toolRoot.appendChild(toolSummary);
  toolRoot.appendChild(toolBody);
  ctx.box.appendChild(toolRoot);

  const wrapper = new Elem('div', 'codeBlockWrapper_abc cc-foldable cc-folded');
  const codeLabel = new Elem('span', 'cc-codelabel cc-foldable');
  codeLabel.addEventListener('click', () => {
    wrapper.className = wrapper.className.replace(/\bcc-folded\b/, '').trim();
  });
  wrapper.appendChild(codeLabel);
  const pre = new Elem('pre');
  pre.appendChild(new Text('foldmarker line'));
  wrapper.appendChild(pre);
  ctx.box.appendChild(wrapper);

  type(ctx, 'deepthought');
  check('a closed thinking block is opened, not jumped into blind',
    details.open === true && countOf(ctx) === '1/1', countOf(ctx));
  type(ctx, 'toolmarker');
  check('a collapsed tool row is expanded',
    toolRoot.getAttribute('data-ccf-tool') === '1' && countOf(ctx) === '1/1',
    toolRoot.getAttribute('data-ccf-tool') + ' ' + countOf(ctx));
  type(ctx, 'foldmarker');
  check('a folded code block is unfolded',
    wrapper.className.indexOf('cc-folded') < 0 && countOf(ctx) === '1/1', countOf(ctx));

  // ---- the screen-reader copy of a prompt is not a second match ---------
  const srRow = new Elem('div', 'message_abc');
  srRow.setAttribute('data-transcript-message', '1');
  const srHeading = new Elem('h3', 'visuallyHidden_abc screenReaderTurnHeading_abc');
  srHeading.appendChild(new Text('You said: srmark and that is all'));
  srRow.appendChild(srHeading);
  const srBubble = new Elem('div', 'userMessage_abc');
  srBubble.appendChild(new Text('srmark and that is all'));
  srRow.appendChild(srBubble);
  ctx.box.appendChild(srRow);
  type(ctx, 'srmark');
  check('a prompt the screen reader repeats counts once',
    countOf(ctx) === '1/1', countOf(ctx) + ' / ' + ctx.find.state.matches.length);

  // ---- the compaction summary is folded, and find can open it ----------
  const summaryRow = new Elem('div', 'message_abc');
  summaryRow.setAttribute('data-transcript-message', '1');
  const summaryBubble = new Elem('div', 'userMessage_abc');
  summaryBubble.appendChild(new Text(
    'This session is being continued from a previous conversation that ran out of context. summar marker here'));
  summaryRow.appendChild(summaryBubble);
  ctx.box.appendChild(summaryRow);
  ctx.window.__ccfFind.summaries();
  check('the compaction summary is folded into a labelled row',
    summaryRow.getAttribute('data-ccf-summary') === '0' &&
    /Compacted summary/.test(summaryRow.querySelector('.ccf-summary-bar').textContent),
    summaryRow.getAttribute('data-ccf-summary'));
  type(ctx, 'summar marker');
  check('a hit inside the folded summary opens it',
    summaryRow.getAttribute('data-ccf-summary') === '1' && countOf(ctx) === '1/1', countOf(ctx));

  // ---- a hit inside the earlier-conversation block ----------------------
  const histblock = new Elem('div', 'historyblock_abc');
  histblock.setAttribute('data-ccf-history', '1');
  const histBody = new Elem('div');
  histBody.style.display = 'none';
  histBody.appendChild(new Text('histmarker from before compaction'));
  let opened = 0;
  histblock.ccfOpen = (open) => { opened++; histBody.style.display = open ? 'block' : 'none'; };
  histblock.appendChild(histBody);
  ctx.box.appendChild(histblock);

  type(ctx, 'histmarker');
  check('a hit in the collapsed earlier-conversation block opens it on the way',
    countOf(ctx) === '1/1' && opened > 0 && histBody.style.display === 'block',
    countOf(ctx) + ' / display=' + histBody.style.display);

  // ---- a hit nobody can reveal is not promised ---------------------------
  const ghost = new Elem('div');
  ghost.style.display = 'none';
  ghost.appendChild(new Text('ghostmarker nobody can reach'));
  ctx.box.appendChild(ghost);
  type(ctx, 'ghostmarker');
  check('a hit in a container we cannot open is not counted',
    countOf(ctx) === '0/0', countOf(ctx));

  // ---- the part of the transcript that is not painted ----------------------
  const hctx = scenario();
  let asked = null;
  hctx.window.__ccHistMore = true;
  hctx.window.__ccHistFind = (q) => {
    asked = q;
    return Promise.resolve({ matches: [{ page: 4, text: 'older hit' }] });
  };
  hctx.fire('keydown', { key: 'f', metaKey: true });
  type(hctx, 'brown');
  await new Promise((r) => setTimeout(r, 0));
  check('a search also asks the host about unloaded history',
    asked === 'brown', String(asked));
  const olderBtn = barOf(hctx).childNodes.find(
    (c) => c.getAttribute && c.getAttribute('data-ccf-older') === '1');
  check('matches outside the painted half are advertised',
    olderBtn && olderBtn.style.display !== 'none' &&
      /1 older/.test(countOf(hctx)) && olderBtn.textContent === '⤒1',
    (olderBtn && olderBtn.textContent) + ' | ' + countOf(hctx));
  check('the counter stays a single line when both facts exist',
    !/here/.test(countOf(hctx)), countOf(hctx));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
