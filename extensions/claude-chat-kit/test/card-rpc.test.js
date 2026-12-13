// Cards and tool durations arriving over RPC instead of through the model.
const fs = require('fs');
const path = require('path');

const RENDERER = path.join(__dirname, '..', 'media', 'card-renderer.js');
const code = fs.readFileSync(RENDERER, 'utf8');

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

class Node {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentNode = null;
    this.className = cls || '';
    this.attrs = {};
    this.style = {};
    this.dataset = {};
    this.handlers = {};
    this._text = '';
  }
  get childNodes() { return this.children; }
  get parentElement() { return this.parentNode; }
  get firstChild() { return this.children[0] || null; }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const sibs = this.parentNode.children;
    return sibs[sibs.indexOf(this) + 1] || null;
  }
  get nextSibling() { return this.nextElementSibling; }
  get previousSibling() {
    if (!this.parentNode) return null;
    const sibs = this.parentNode.children;
    return sibs[sibs.indexOf(this) - 1] || null;
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    c.parentNode = null;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  getBoundingClientRect() { return { top: 0, left: 0, width: 600, height: 400, bottom: 400, right: 600 }; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }

  matches(sel) { return match(this, sel); }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (match(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (match(n, sel)) return n;
    return null;
  }
}

function match(n, sel) {
  if (!n || n.nodeType !== 1) return false;
  if (sel.indexOf('code.') === 0) {
    return n.tagName === 'CODE' && String(n.className).indexOf(sel.slice(5)) >= 0;
  }
  if (sel === '[data-transcript-message]') return n.hasAttribute('data-transcript-message');
  if (sel === '[data-ccf-tool]') return n.hasAttribute('data-ccf-tool');
  if (sel === '[data-ccf-fence]') return n.hasAttribute('data-ccf-fence');
  let m = /^\[data-ccf-card-ts="(\d+)"\]$/.exec(sel);
  if (m) return n.getAttribute('data-ccf-card-ts') === m[1];
  m = /^\[data-bookmark-uuid="([\w-]+)"\]$/.exec(sel);
  if (m) return n.getAttribute('data-bookmark-uuid') === m[1];
  m = /^\[class\*='([\w-]+)'\]$/.exec(sel);
  if (m) return n.className.indexOf(m[1]) >= 0;
  return false;
}

function scenario(opts) {
  const o = opts || {};
  const body = new Node('body');
  const box = new Node('div', 'messagesContainer_x');
  box.clientHeight = 600;
  box.scrollTop = 0;
  body.appendChild(box);

  const row = (cls, uuid) => {
    const d = new Node('div', cls || 'message_x');
    d.setAttribute('data-transcript-message', '1');
    if (uuid) d.setAttribute('data-bookmark-uuid', uuid);
    box.appendChild(d);
    return d;
  };
  row();
  row();

  // A changed-files fence in the transcript, the way the model writes one.
  let fence = null;
  if (o.fence !== undefined) {
    const holder = new Node('div');
    const pre = new Node('pre');
    const code = new Node('code', 'language-changed-files');
    code.textContent = typeof o.fence === 'string' ? o.fence : JSON.stringify(o.fence);
    pre.appendChild(code);
    holder.appendChild(pre);
    box.appendChild(holder);
    fence = { holder, pre, code };
  }

  // Tool rows live inside a message row, the way the official view renders
  // them; the card is expected to land after the last message, not among them.
  const toolRow = (name) => {
    const root = new Node('div', 'root_x');
    root.setAttribute('data-ccf-tool', '0');
    const summary = new Node('div', 'toolSummary_x');
    const nm = new Node('span', 'toolNameText_x');
    nm.textContent = name;
    summary.appendChild(nm);
    root.appendChild(summary);
    const bodyEl = new Node('div', 'toolBody_x');
    bodyEl.textContent = 'output of ' + name;
    root.appendChild(bodyEl);
    if (!holder) holder = row();
    holder.appendChild(root);
    return root;
  };
  let holder = null;

  const doc = {
    readyState: 'complete',
    body,
    head: new Node('head'),
    documentElement: new Node('html'),
    createElement: (t) => new Node(t),
    createElementNS: (ns, t) => new Node(t),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const intervals = [];
  const window = {
    __ccCfCardInstalled: false,
    __ccSessionId: 'sid-12345678',
    // The legacy suites exercise per-turn mounting; the run-summary suites
    // below flip this back on.
    __ccfCardMerge: false,
    addEventListener: () => {},
    getComputedStyle: () => ({ display: 'block' }),
    CSS: { highlights: { set: () => {}, delete: () => {} } },
  };
  const sandbox = {
    window,
    document: doc,
    console,
    setTimeout: (f) => { f(); return 1; },
    clearTimeout: () => {},
    setInterval: (f) => { intervals.push(f); return intervals.length; },
    MutationObserver: class { observe() {} },
    Highlight: class { add() {} },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  sandbox.globalThis = sandbox;
  require('vm').createContext(sandbox);
  require('vm').runInContext(code, sandbox);
  return { box, row, toolRow, window, doc, fence, cards: window.__ccfCards };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// The renderer's card fetch resolves on a promise chain, so a single macrotask
// is not always enough on a slow CI box: poll() returns before the `then` has
// run and the assertion reads the state from before the fetch. Wait for the
// effect instead of for one tick.
async function until(fn, label, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + label);
    await new Promise((r) => setTimeout(r, 5));
  }
}

(async () => {
  // ---- a card the hook wrote arrives over RPC ------------------------------
  const ctx = scenario();
  ctx.toolRow('Read');
  const payload = { version: 2, cwd: '/w', files: [{ p: 'a.js', s: 'modified', e: true }] };
  let asked = 0;
  ctx.window.__ccCards = () => {
    asked++;
    return Promise.resolve({ cards: [{ ts: 1000, payload }] });
  };
  let announced = 0;
  ctx.window.__ccCardCap = () => { announced++; };

  ctx.cards.poll();
  await tick();
  const mounted = ctx.box.querySelector('[data-ccf-card-ts="1000"]');
  check('the payload from the host becomes a card', !!mounted, String(!!mounted));
  check('a card with no message uuid goes to the end of the transcript', mounted &&
    mounted.parentNode === ctx.box && ctx.box.children.indexOf(mounted) === ctx.box.children.length - 1,
    String(mounted && ctx.box.children.indexOf(mounted)));

  // ---- a card that names its message lands under that message -------------
  const pinned = scenario();
  const first = pinned.box.children[0];
  first.setAttribute('data-bookmark-uuid', 'aaaaaaaa-1111-2222-3333-444444444444');
  pinned.window.__ccCards = () => Promise.resolve({
    cards: [{ ts: 2000, uuid: 'aaaaaaaa-1111-2222-3333-444444444444', payload }],
  });
  pinned.cards.poll();
  await tick();
  const placed = pinned.box.querySelector('[data-ccf-card-ts="2000"]');
  check('the card is attached to its own turn, not the bottom',
    !!placed && pinned.box.children.indexOf(placed) === 1,
    String(placed && pinned.box.children.indexOf(placed)));

  // ---- an older card whose turn is gone must not pile up at the bottom ----
  const stale = scenario();
  stale.window.__ccCards = () => Promise.resolve({ cards: [
    { ts: 3000, uuid: 'bbbbbbbb-1111-2222-3333-444444444444', payload },
    { ts: 4000, uuid: 'cccccccc-1111-2222-3333-444444444444', payload },
  ] });
  stale.cards.poll();
  await tick();
  check('an unplaceable older card is skipped, the newest still shows',
    !stale.box.querySelector('[data-ccf-card-ts="3000"]') &&
      !!stale.box.querySelector('[data-ccf-card-ts="4000"]'),
    String(stale.box.querySelectorAll('[data-ccf-card-ts]').length));
  check('the page announces card support', announced === 1, String(announced));

  // ---- re-mounting is idempotent, and survives React dropping the node ----
  ctx.cards.state.at = 0;
  ctx.cards.poll();
  await tick();
  check('polling again does not duplicate the card',
    ctx.box.querySelectorAll('[data-ccf-card-ts="1000"]').length === 1,
    String(ctx.box.querySelectorAll('[data-ccf-card-ts="1000"]').length));

  ctx.box.removeChild(mounted);
  ctx.cards.state.at = 0;
  ctx.cards.poll();
  await tick();
  check('a dropped card is mounted again on the next poll',
    ctx.box.querySelectorAll('[data-ccf-card-ts="1000"]').length === 1);

  // ---- a brand-new conversation has no session id yet ---------------------
  // The host resolves the session from the request's channel, so the page must
  // still ask and announce. Refusing to ask was what sent the first turn of
  // every new conversation back through the model echo.
  const early = scenario();
  let earlyAsked = 0;
  let earlyAnnounced = 0;
  early.window.__ccSessionId = undefined;
  early.window.__ccCards = () => { earlyAsked++; return Promise.resolve({ cards: [] }); };
  early.window.__ccCardCap = () => { earlyAnnounced++; return Promise.resolve({ ok: false }); };
  early.cards.poll();
  await tick();
  check('without a session id the page still asks the host', earlyAsked === 1, String(earlyAsked));
  check('and still announces card support', earlyAnnounced === 1, String(earlyAnnounced));
  early.cards.state.at = 0;
  early.cards.poll();
  await tick();
  check('an unconfirmed claim is not retried on the very next poll',
    earlyAnnounced === 1, String(earlyAnnounced));

  // A claim the host could not place stays due, so the next retry window lands
  // as soon as the session gets its name.
  early.window.__ccSessionId = 'sid-abcdefgh';
  early.cards.state.at = 0;
  early.cards.state.announced = Date.now() - 6000;
  early.cards.poll();
  await tick();
  check('the claim is retried once the page learns its session id',
    earlyAnnounced === 2, String(earlyAnnounced));

  // ---- a hidden page keeps its claim fresh but does not fetch -------------
  const hidden = scenario();
  hidden.doc.hidden = true;
  let hiddenAsked = 0;
  let hiddenAnnounced = 0;
  hidden.window.__ccCards = () => { hiddenAsked++; return Promise.resolve({ cards: [] }); };
  hidden.window.__ccCardCap = () => { hiddenAnnounced++; return Promise.resolve({ ok: true }); };
  hidden.cards.poll();
  await tick();
  check('a hidden page still announces, so its claim does not expire',
    hiddenAnnounced === 1, String(hiddenAnnounced));
  check('a hidden page does not fetch cards', hiddenAsked === 0, String(hiddenAsked));

  // ---- one card per run ----------------------------------------------------
  // A prompt answered in several turns (background subagents resuming the CLI)
  // produced a card per Stop; the segments are held and merged into one card
  // under the final turn.
  // The view's own rows: a `_X` with `.type` and `.content` — NOT the
  // transcript's `.message.content`. Reading only the record shape made every
  // prompt boundary invisible and merged whole tasks.
  // Faithful view rows: blocks are wrapped (`{content: {type, text}}`), which is
  // what the renderer has to unwrap to read a prompt.
  const vrow = (type, uuid, text) => ({ type, uuid, content: [{ content: { type: 'text', text } }] });
  const runView = {
    messages: {
      value: [
        vrow('user', 'u-run-1', 'go'),
        vrow('assistant', 'a-run-1', 'part 1'),
        vrow('assistant', 'a-run-2', 'part 2'),
      ],
    },
    busy: { value: false },
    runningAgentCallIds: () => new Set(),
  };
  const fileA = { p: 'a.js', s: 'written', e: true, add: 10, del: 0 };
  const fileB = { p: 'b.js', s: 'modified', e: true, add: 1, del: 2 };
  const cardsOf = (ts, uuid, files) => ({ ts, uuid, payload: { version: 2, cwd: '/w', files } });
  // Live cards are written now, while the page is watching; a snapshot from
  // before the page opened is history and mounts at once (tested below).
  const T1 = Date.now();
  const T2 = T1 + 1;

  const merged = scenario();
  merged.window.__ccfCardMerge = true;
  merged.window.__ccSession = runView;
  merged.window.__ccCards = () => Promise.resolve({
    cards: [cardsOf(T1, 'a-run-1', [fileA]), cardsOf(T2, 'a-run-2', [fileB])],
  });
  // The second row is the run's final turn; the merged card belongs under it.
  merged.box.children[1].setAttribute('data-bookmark-uuid', 'a-run-2');
  merged.cards.poll();
  await until(() => merged.cards.hold.list().length === 2, 'the held segments');
  check('a mid-run card is held back, not mounted',
    merged.cards.hold.list().length === 2 && !merged.box.querySelector('[data-ccf-card-ts]'),
    String(merged.cards.hold.list().length));
  // Settle: the run has been idle longer than the hold window.
  merged.cards.hold.at(Date.now() - merged.cards.hold.settle - 1000, Date.now() - merged.cards.hold.settle - 1000);
  merged.cards.state.at = 0;
  merged.cards.poll();
  await until(() => !!merged.box.querySelector('[data-ccf-card-ts="' + T2 + '"]'), 'the merged card');
  const mergedCard = merged.box.querySelector('[data-ccf-card-ts="' + T2 + '"]');
  check('the run settles into one card under its final turn',
    !!mergedCard && merged.box.children.indexOf(mergedCard) === 2,
    String(mergedCard && merged.box.children.indexOf(mergedCard)));
  check('the merged card carries no leftover per-turn cards',
    !merged.box.querySelector('[data-ccf-card-ts="' + T1 + '"]') &&
      merged.box.querySelectorAll('[data-ccf-card-ts="' + T2 + '"]').length === 1,
    String(merged.box.querySelectorAll('[data-ccf-card-ts="' + T2 + '"]').length));
  const mergedText = mergedCard.textContent || '';
  check('the merged card sums the per-turn counts',
    mergedText.includes('+11') && mergedText.includes('-2') &&
      mergedText.includes('a.js') && mergedText.includes('b.js'),
    mergedText.slice(0, 120));

  // While the session is busy (or a background subagent is running) the card
  // stays held, even across a long quiet gap.
  const busyRun = scenario();
  busyRun.window.__ccfCardMerge = true;
  busyRun.window.__ccSession = Object.assign({}, runView, {
    runningAgentCallIds: () => new Set(['agent-1']),
  });
  busyRun.window.__ccCards = () => Promise.resolve({ cards: [cardsOf(T1, 'a-run-1', [fileA])] });
  busyRun.cards.poll();
  await tick();
  check('a working background subagent keeps the card held',
    busyRun.cards.hold.list().length === 1 && !busyRun.box.querySelector('[data-ccf-card-ts]'),
    String(busyRun.cards.hold.list().length));
  busyRun.cards.state.at = 0;
  busyRun.cards.poll();
  await tick();
  check('and it is not mounted on a later poll while the agent runs',
    busyRun.cards.hold.list().length === 1 && !busyRun.box.querySelector('[data-ccf-card-ts]'),
    String(busyRun.cards.hold.list().length));

  // A fresh prompt closes the run: the held card is shown even though the
  // session is busy again.
  const closedRun = scenario();
  closedRun.window.__ccfCardMerge = true;
  closedRun.window.__ccSession = {
    messages: {
      value: [
        vrow('user', 'u-1', 'go'),
        vrow('assistant', 'a-run-1', 'part 1'),
        vrow('user', 'u-2', 'next'),
      ],
    },
    busy: { value: true },
    runningAgentCallIds: () => new Set(),
  };
  closedRun.window.__ccCards = () => Promise.resolve({ cards: [cardsOf(T1, 'a-run-1', [fileA])] });
  closedRun.box.children[1].setAttribute('data-bookmark-uuid', 'a-run-1');
  closedRun.cards.poll();
  await tick();
  check('a new prompt flushes the run it closed',
    !closedRun.cards.hold.list().length && !!closedRun.box.querySelector('[data-ccf-card-ts="' + T1 + '"]'),
    String(closedRun.cards.hold.list().length));

  // Cards from two different runs (a prompt between them) never merge.
  const twoRuns = scenario();
  twoRuns.window.__ccfCardMerge = true;
  twoRuns.window.__ccSession = {
    messages: {
      value: [
        vrow('user', 'u-1', 'go'),
        vrow('assistant', 'a-run-1', 'part 1'),
        vrow('user', 'u-2', 'again'),
        vrow('assistant', 'a-run-2', 'part 2'),
      ],
    },
    busy: { value: false },
    runningAgentCallIds: () => new Set(),
  };
  twoRuns.box.children[0].setAttribute('data-bookmark-uuid', 'a-run-1');
  twoRuns.box.children[1].setAttribute('data-bookmark-uuid', 'a-run-2');
  twoRuns.window.__ccCards = () => Promise.resolve({
    cards: [cardsOf(T1, 'a-run-1', [fileA]), cardsOf(T2, 'a-run-2', [fileB])],
  });
  twoRuns.cards.poll();
  await tick();
  // Settle: both runs are long over, but a prompt between the turns keeps
  // them apart.
  twoRuns.cards.hold.at(Date.now() - 60000, Date.now() - 60000);
  twoRuns.cards.state.at = 0;
  twoRuns.cards.poll();
  await tick();
  check('cards from separate runs stay separate',
    !!twoRuns.box.querySelector('[data-ccf-card-ts="' + T1 + '"]') &&
      !!twoRuns.box.querySelector('[data-ccf-card-ts="' + T2 + '"]'),
    String(twoRuns.box.querySelectorAll('[data-ccf-card-ts]').length));

  // The history splice inserts transcript records (`.message.content`) into the
  // same list, so that shape must be read as well.
  const spliced = scenario();
  spliced.window.__ccfCardMerge = true;
  spliced.window.__ccSession = {
    messages: {
      value: [
        { type: 'user', uuid: 'u-1', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } },
        { type: 'assistant', uuid: 'a-run-1', message: { role: 'assistant', content: [{ type: 'text', text: 'part 1' }] } },
        { type: 'user', uuid: 'u-2', message: { role: 'user', content: [{ type: 'text', text: 'again' }] } },
        { type: 'assistant', uuid: 'a-run-2', message: { role: 'assistant', content: [{ type: 'text', text: 'part 2' }] } },
      ],
    },
    busy: { value: false },
    runningAgentCallIds: () => new Set(),
  };
  spliced.box.children[0].setAttribute('data-bookmark-uuid', 'a-run-1');
  spliced.box.children[1].setAttribute('data-bookmark-uuid', 'a-run-2');
  spliced.window.__ccCards = () => Promise.resolve({
    cards: [cardsOf(T1, 'a-run-1', [fileA]), cardsOf(T2, 'a-run-2', [fileB])],
  });
  spliced.cards.poll();
  await tick();
  spliced.cards.hold.at(Date.now() - 60000, Date.now() - 60000);
  spliced.cards.state.at = 0;
  spliced.cards.poll();
  await tick();
  check('a spliced record row is a prompt boundary too',
    !!(spliced.box.querySelector('[data-ccf-card-ts="' + T1 + '"]') &&
      spliced.box.querySelector('[data-ccf-card-ts="' + T2 + '"]')),
    String(spliced.box.querySelectorAll('[data-ccf-card-ts]').length));

  // A synthesized user row (an interrupt notice) is not a prompt: the run keeps
  // its segments together.
  const interrupted = scenario();
  interrupted.window.__ccfCardMerge = true;
  interrupted.window.__ccSession = {
    messages: {
      value: [
        vrow('user', 'u-1', 'go'),
        vrow('assistant', 'a-run-1', 'part 1'),
        Object.assign(vrow('user', 'u-int', 'Request interrupted by user'), { isSynthetic: true }),
        vrow('user', 'u-notify', '<task-notification>task b finished</task-notification>'),
        vrow('assistant', 'a-run-2', 'part 2'),
      ],
    },
    busy: { value: false },
    runningAgentCallIds: () => new Set(),
  };
  interrupted.box.children[1].setAttribute('data-bookmark-uuid', 'a-run-2');
  interrupted.window.__ccCards = () => Promise.resolve({
    cards: [cardsOf(T1, 'a-run-1', [fileA]), cardsOf(T2, 'a-run-2', [fileB])],
  });
  interrupted.cards.poll();
  await tick();
  interrupted.cards.hold.at(Date.now() - 60000, Date.now() - 60000);
  interrupted.cards.state.at = 0;
  interrupted.cards.poll();
  await tick();
  check('a synthesized row does not split the run',
    !interrupted.box.querySelector('[data-ccf-card-ts="' + T1 + '"]') &&
      !!interrupted.box.querySelector('[data-ccf-card-ts="' + T2 + '"]'),
    String(interrupted.box.querySelectorAll('[data-ccf-card-ts]').length));

  // ---- opening a conversation must not wait out the merge window ----------
  // The fetched cards were written before this page started, so the runs they
  // belong to are over. Holding them for the settle window made a card show up
  // several seconds after the conversation was already on screen.
  const replay = scenario();
  replay.window.__ccfCardMerge = true;
  replay.window.__ccSession = runView;
  const OLD_TS = Date.now() - 60 * 60 * 1000;
  replay.window.__ccCards = () => Promise.resolve({
    cards: [cardsOf(OLD_TS, 'a-run-1', [fileA])],
  });
  replay.cards.poll();
  await tick();
  check('a card written before the page opened mounts on the first answer',
    !!replay.box.querySelector('[data-ccf-card-ts="' + OLD_TS + '"]'),
    String(replay.cards.hold.list().length));

  // ---- a fence in the transcript is model noise on a served page ----------
  // The bridge exists, so the hook writes cards instead of asking for a fence;
  // a fence here is the model imitating the old protocol from its history.
  const fakeFence = { version: 2, cwd: '/w', files: [{ p: 'old.js', s: 'modified', e: true }] };
  // The host's card for a turn mounts right after the message row; the fence
  // copy inside that row is the model echoing the payload and goes away.
  const sameTurn = scenario();
  const turnRow = new Node('div');
  turnRow.setAttribute('data-bookmark-uuid', 'aaaaaaaa-1111-2222-3333-444444444444');
  sameTurn.box.appendChild(turnRow);
  const stHolder = new Node('div');
  const stPre = new Node('pre');
  const stCode = new Node('code', 'language-changed-files');
  stCode.textContent = JSON.stringify(fakeFence);
  stPre.appendChild(stCode);
  stHolder.appendChild(stPre);
  turnRow.appendChild(stHolder);
  sameTurn.window.__ccCards = () => Promise.resolve({
    type: 'cc_cards_response', sid: 'sid-12345678',
    cards: [{ ts: 7000, uuid: 'aaaaaaaa-1111-2222-3333-444444444444', payload: fakeFence }],
  });
  sameTurn.cards.poll();
  await tick();
  sameTurn.cards.scan();
  check('the host card supersedes the fence for its own turn',
    !!sameTurn.box.querySelector('[data-ccf-card-ts="7000"]') &&
      !sameTurn.box.querySelector('[data-ccf-fence]') && stPre.style.display === 'none',
    JSON.stringify({
      card: !!sameTurn.box.querySelector('[data-ccf-card-ts="7000"]'),
      fence: !!sameTurn.box.querySelector('[data-ccf-fence]'),
      pre: stPre.style.display,
    }));

  // A served transcript can still hold a fence for a turn the hook never
  // wrote to disk (delivered while the page had no capability claim). Opening
  // that history must keep the card — it used to flash and then be dropped
  // wholesale the moment the host answered.
  const fenceOnly = scenario();
  fenceOnly.window.__ccSessionId = 'sid-12345678';
  fenceOnly.window.__ccCards = () => Promise.resolve({
    type: 'cc_cards_response', sid: 'sid-12345678', cards: [],
  });
  const foHolder = new Node('div');
  const foPre = new Node('pre');
  const foCode = new Node('code', 'language-changed-files');
  foCode.textContent = JSON.stringify(fakeFence);
  foPre.appendChild(foCode);
  foHolder.appendChild(foPre);
  fenceOnly.box.appendChild(foHolder);
  fenceOnly.cards.poll();
  await tick();
  fenceOnly.cards.scan();
  check('a fence with no host card for its turn stays as the card',
    !!fenceOnly.box.querySelector('[data-ccf-fence]') && foPre.style.display === 'none',
    String(!!fenceOnly.box.querySelector('[data-ccf-fence]')));

  // The host answered, but could not name this page's session (`sid: null`).
  // That is not an answer about this transcript: the hook has no capability
  // claim for it and will deliver the next card as a fence, so the fence must
  // render. Treating the empty list as "served" hid the only copy of the card.
  const unnamed = scenario();
  unnamed.window.__ccSessionId = undefined;
  unnamed.window.__ccCards = () => Promise.resolve({
    type: 'cc_cards_response', sid: null, cards: [],
  });
  const uHolder = new Node('div');
  const uPre = new Node('pre');
  const uCode = new Node('code', 'language-changed-files');
  uCode.textContent = JSON.stringify(fakeFence);
  uPre.appendChild(uCode);
  uHolder.appendChild(uPre);
  unnamed.box.appendChild(uHolder);
  unnamed.cards.poll();
  await tick();
  unnamed.cards.scan();
  check('a host that could not name the session keeps the fence as the card',
    !!unnamed.box.querySelector('[data-ccf-fence]') && uPre.style.display === 'none',
    String(!!unnamed.box.querySelector('[data-ccf-fence]')));

  // A page the host cannot serve keeps the legacy path: the fence is the card.
  const legacy = scenario({ fence: fakeFence });
  legacy.cards.scan();
  check('a page with no bridge still renders the fence as a card',
    !!legacy.box.querySelector('[data-ccf-fence]') && legacy.fence.pre.style.display === 'none',
    String(!!legacy.box.querySelector('[data-ccf-fence]')));

  // An empty payload is never a card, and is not worth showing as JSON either.
  const empty = scenario({ fence: { version: 2, cwd: '/w', files: [] } });
  empty.cards.scan();
  check('an empty fence renders no card and no raw block',
    !empty.box.querySelector('[data-ccf-fence]') && empty.fence.pre.style.display === 'none',
    String(empty.box.querySelectorAll('[data-ccf-card-ts]').length));
  const emptyMount = scenario();
  emptyMount.cards.mount({ ts: 9000, payload: { version: 2, cwd: '/w', files: [] } }, true);
  check('a payload with no files never mounts', !emptyMount.box.querySelector('[data-ccf-card-ts]'));

  // ---- tool durations -----------------------------------------------------
  const t = scenario();
  const r1 = t.toolRow('Read');
  const r2 = t.toolRow('Bash');
  const r3 = t.toolRow('Read');
  t.window.__ccToolTimes = () => Promise.resolve({
    // newest first, the way the host answers
    tools: [
      { id: 'c', name: 'Read', ms: 420 },
      { id: 'b', name: 'Bash', ms: 5200 },
      { id: 'a', name: 'Read', ms: 900 },
    ],
  });
  t.cards.fetch();
  await tick();
  const ms = (root) => {
    const span = root.querySelector("[class*='ccf-tool-ms']");
    return span ? span.textContent : '';
  };
  check('the newest row takes the newest call of the same name',
    ms(r3) === '· 420ms', ms(r3));
  check('a different tool in between keeps its own time',
    ms(r2) === '· 5.2s', ms(r2));
  check('the oldest row takes the remaining call',
    ms(r1) === '· 900ms', ms(r1));
  // The duration sits at the end of the row, where the old manual preview
  // used to, so the official name + description read untouched. The flex
  // rule keyed on data-ccf-ms keeps it on the same line.
  const summaryEl = r1.querySelector("[class*='toolSummary_']");
  const msEl = r1.querySelector("[class*='ccf-tool-ms']");
  check('the duration sits at the end of the summary',
    msEl.parentNode === summaryEl && msEl === summaryEl.children[summaryEl.children.length - 1],
    String(msEl && msEl.parentNode && msEl.parentNode.className));
  check('the row is marked for the single-line layout',
    r1.getAttribute('data-ccf-ms') === '1', String(r1.getAttribute('data-ccf-ms')));

  // ---- exact ids when React exposes them ---------------------------------
  // Same tool name three times: only the id can tell which call is which.
  const exact = scenario();
  const rowsById = ['id-1', 'id-2', 'id-3'].map((id) => {
    const root = exact.toolRow('Read');
    root['__reactFiber$abc'] = {
      memoizedProps: {},
      return: { memoizedProps: { content: { type: 'tool_use', id: id, name: 'Read' } }, return: null },
    };
    return root;
  });
  exact.window.__ccToolTimes = () => Promise.resolve({
    tools: [
      { id: 'id-3', name: 'Read', ms: 30 },
      { id: 'id-2', name: 'Read', ms: 2000 },
      { id: 'id-1', name: 'Read', ms: 500 },
    ],
  });
  exact.cards.fetch();
  await tick();
  const byIdText = (root) => {
    const span = root.querySelector("[class*='ccf-tool-ms']");
    return span ? span.textContent : '';
  };
  check('ids beat names: the newest row takes its own call',
    byIdText(rowsById[2]) === '· 30ms', byIdText(rowsById[2]));
  check('ids beat names: the middle row takes its own call',
    byIdText(rowsById[1]) === '· 2.0s', byIdText(rowsById[1]));
  check('ids beat names: the oldest row takes its own call',
    byIdText(rowsById[0]) === '· 500ms', byIdText(rowsById[0]));

  // A row whose call is not in the list (still running) must not borrow a
  // neighbour's time, and must not shift the ones below it.
  const running = scenario();
  const done = running.toolRow('Bash');
  const live = running.toolRow('Bash');
  live['__reactFiber$abc'] = {
    memoizedProps: {},
    return: { memoizedProps: { content: { type: 'tool_use', id: 'running-call' } }, return: null },
  };
  running.window.__ccToolTimes = () => Promise.resolve({ tools: [{ id: 'done-call', name: 'Bash', ms: 700 }] });
  running.cards.fetch();
  await tick();
  check('a running call stays unlabelled', !live.querySelector("[class*='ccf-tool-ms']"));
  check('and the finished call below it still gets its own time',
    (done.querySelector("[class*='ccf-tool-ms']") || {}).textContent === '· 700ms',
    (done.querySelector("[class*='ccf-tool-ms']") || {}).textContent);

  // ---- a re-render must not stack a second span ---------------------------
  t.cards.annotate();
  check('annotating twice does not add a second span',
    r1.querySelectorAll("[class*='ccf-tool-ms']").length === 1,
    String(r1.querySelectorAll("[class*='ccf-tool-ms']").length));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
