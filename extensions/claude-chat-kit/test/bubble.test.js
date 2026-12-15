// The prompt bubble's footer: Copy and Expand join the official message
// actions under a bubble that hugs its text. The suite also pins the layout
// contract that made the top-right action circle unclickable: prompt rows are
// no longer given `content-visibility` (its paint containment clipped it).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RENDERER = path.join(__dirname, '..', 'media', 'card-renderer.js');
const code = fs.readFileSync(RENDERER, 'utf8');
const POLISH = path.join(__dirname, '.artifacts', 'chat-polish.js');

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

// ---- DOM -------------------------------------------------------------------
class Text {
  constructor(v) {
    this.nodeType = 3;
    this.nodeValue = String(v);
    this.parentNode = null;
  }
  get textContent() { return this.nodeValue; }
}

class Elem {
  constructor(tag, cls) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = cls || '';
    this.attrs = {};
    this.style = {};
    this.handlers = {};
    this._text = '';
    this.tabIndex = -1;
    this.clientHeight = 0;
    this.scrollHeight = 0;
    this.classList = {
      contains: (c) => this.className.split(/\s+/).indexOf(c) >= 0,
      add: (...cs) => { for (const c of cs) if (!this.classList.contains(c)) this.className = (this.className + ' ' + c).trim(); },
      remove: (...cs) => { this.className = this.className.split(/\s+/).filter((x) => cs.indexOf(x) < 0).join(' '); },
      toggle: (c, force) => {
        const has = this.classList.contains(c);
        const want = force === undefined ? !has : !!force;
        if (want && !has) this.classList.add(c);
        if (!want && has) this.classList.remove(c);
        return want;
      },
    };
  }
  get firstChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode; }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    if (!e.target) e.target = this;
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  cloneNode() {
    const copy = new Elem(this.tagName, this.className);
    copy.attrs = { ...this.attrs };
    copy._text = this._text;
    for (const c of this.children) copy.appendChild(c.cloneNode());
    return copy;
  }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (match(n, sel)) return n;
    return null;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const parts = sel.split(/\s+/);
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (chain(c, parts)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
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
  const fn = (n) => n && n.tagName && (!tag || n.tagName === tag) && tests.every((t) => t(n));
  cache.set(sel, fn);
  return fn;
}
const value = (n, attr) => (attr === 'class' ? n.className : attr in n.attrs ? n.attrs[attr] : null);
const match = (n, sel) => atom(sel)(n);
function chain(n, parts) {
  if (!atom(parts[parts.length - 1])(n)) return false;
  let i = parts.length - 2;
  let p = n.parentNode;
  while (i >= 0 && p) {
    if (atom(parts[i])(p)) i--;
    p = p.parentNode;
  }
  return i < 0;
}

// ---- fixture ---------------------------------------------------------------
function transcript(opts) {
  const o = opts || {};
  const body = new Elem('body');
  const head = new Elem('head');
  const box = new Elem('div', 'messagesContainer_abc');
  box.clientHeight = 600;
  box.scrollHeight = 600;
  body.appendChild(box);

  // The real view puts all three classes on every prompt row: the row itself
  // carries `stickyHeader_` (position:sticky while its reply scrolls past).
  const user = new Elem('div', 'message_abc userMessageContainer_abc stickyHeader_abc');
  user.setAttribute('data-transcript-message', '1');
  const inner = new Elem('div', 'userMessageContainer_abc');
  const actions = new Elem('div', 'container_abc');
  const trigger = new Elem('button', 'actionButton_abc');
  trigger.setAttribute('title', 'Message actions');
  trigger.setAttribute('aria-expanded', 'false');
  actions.appendChild(trigger);
  inner.appendChild(actions);
  const bubble = new Elem('div', 'userMessage_abc');
  if (o.long) {
    bubble.clientHeight = 100;
    bubble.scrollHeight = 300;
  }
  const content = new Elem('div', 'content_abc');
  const text = new Elem('span', '');
  text.textContent = o.text || 'please explain this';
  content.appendChild(text);
  if (o.showMore) {
    const more = new Elem('button', 'expandButton_abc');
    more.textContent = 'Show more';
    content.appendChild(more);
  }
  if (o.attachments) {
    const att = new Elem('div', 'userMessageAttachments_abc');
    att.textContent = 'image.png';
    bubble.appendChild(att);
  }
  bubble.appendChild(content);
  inner.appendChild(bubble);
  user.appendChild(inner);
  box.appendChild(user);

  const copied = [];
  const timers = [];
  const document = {
    readyState: 'complete',
    body,
    head,
    documentElement: head,
    createElement: (t) => new Elem(t),
    createElementNS: (ns, t) => new Elem(t),
    addEventListener: () => {},
    getElementById: () => null,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const window = {
    __ccCfCardInstalled: false,
    innerWidth: 800,
    innerHeight: 900,
    addEventListener: () => {},
  };
  const sandbox = {
    window, document, console,
    navigator: {
      clipboard: {
        writeText: (t) => { copied.push(t); return Promise.resolve(); },
      },
    },
    setTimeout: (f) => { timers.push(f); return timers.length; },
    clearTimeout: () => {},
    setInterval: () => 0,
    MutationObserver: class { observe() {} },
    Event: class { constructor(t, x) { this.type = t; this.bubbles = !!(x && x.bubbles); } },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { body, box, head, user, inner, actions, trigger, bubble, copied, timers, window };
}

const buttonOf = (ctx, kind) => ctx.actions.querySelector('[data-ccf-userbtn="' + kind + '"]');

(async () => {
  // ---- the layout contract ------------------------------------------------
  const polish = fs.readFileSync(POLISH, 'utf8');
  check('prompt rows are not paint-contained',
    !/\[class\*="userMessageContainer_"\]\:not\(\[class\*="stickyHeader_"\]\)\{\s*content-visibility/.test(polish),
    'the compiled polish CSS still targets prompt rows');

  // ---- tagging and the two new buttons -----------------------------------
  let ctx = transcript({});
  check('the prompt row is tagged', ctx.user.getAttribute('data-ccf-bubble') === '1');
  check('the bubble box is tagged', ctx.inner.getAttribute('data-ccf-bubble-box') === '1');
  check('the official actions container is tagged', ctx.actions.getAttribute('data-ccf-msg-actions') === '1');
  check('copy and expand join the official action', !!buttonOf(ctx, 'copy') && !!buttonOf(ctx, 'expand'),
    ctx.actions.children.map((c) => c.getAttribute('data-ccf-userbtn') || c.className).join(' | '));
  const bubbleCss = (ctx.head.children.find((c) => c.id === 'ccf-bubble-style') || {}).textContent || '';
  // Keyed to the view's own markup, and injected at start-up: a prompt is laid
  // out on its first paint. Tagging rows first and styling them afterwards
  // restyled mounted history and made the transcript lurch while scrolling.
  check('the prompt layout is keyed to the official markup',
    bubbleCss.includes("[data-transcript-message][class*='userMessageContainer_'][class]"),
    bubbleCss.slice(0, 90));
  check('the bubble sheet is injected before the transcript mounts',
    /bubbleStyles\(\);\s*\n\s*if \(document\.readyState === "loading"\)/.test(code));
  // The official row is position:sticky with a full-width gradient; a hugging
  // bubble inside it reads as floating. The row has to stay in flow.
  check('the prompt row leaves the official sticky flow',
    bubbleCss.includes(":not([data-ccf-summary]){position:static"),
    bubbleCss.slice(0, 90));
  check('the bubble is anchored to the right edge',
    bubbleCss.includes(" > [class*='userMessageContainer_'][class]{position:relative;display:flex;" +
      'flex-direction:column;align-items:flex-end') &&
    bubbleCss.includes('margin-left:auto'),
    bubbleCss.slice(0, 160));
  // The new look keeps its own prompt document at the official full width.
  // A right-hugging bubble was dropped: the document's text is a
  // shrink-wrapped block span where fit-content resolves to min-content (one
  // CJK character per line), and the host remaps its containers, so a
  // max-content hug could not be trusted. Full width always lays out.
  check('the new look prompt keeps the official full width',
    bubbleCss.includes(
      "body[data-look='new'] [data-transcript-message][class*='userMessageContainer_'][class]" +
      ":not([data-ccf-summary]) > div{width:100%;max-width:none;margin-left:0"),
    'new-look prompt rule');
  check('the new look prompt does not float pinned',
    /body\[data-look='new'\][^{]*userMessageContainer_[^{]*\{position:relative;top:auto!important;background-image:none\}/.test(bubbleCss) &&
      /body\[data-look='new'\][^{]*> \[data-pinned-line\]\{display:none!important\}/.test(bubbleCss) &&
      /userMessageContainer_[^{]*> div > \[data-sender\]\{position:static\}/.test(bubbleCss),
    'row, pinned-line and sender rules');
  // A prompt long enough to fold carries [data-folds][data-tall], and the host
  // then offsets the row upward with a `top` written for its `position:sticky`
  // header (`calc(var(--pinned-height) + 20px - var(--header-height))`). The
  // row is out of sticky here, so that offset became a real upward shift: on
  // the real 2.1.346 sheets a 150px-tall prompt computed top:-75px and painted
  // over the tail of the reply above it. It is `!important` because the host's
  // pin rules tie with this selector, so a later sheet could restore it.
  check('the new look prompt drops the host pin offset',
    /body\[data-look='new'\][^{]*userMessageContainer_[^{]*\{position:relative;top:auto!important;/
      .test(bubbleCss),
    'new-look row rule');
  check('the bubble keeps a thin outline',
    bubbleCss.includes('padding:10px 14px;border:1px solid var(--app-input-border'),
    bubbleCss.slice(0, 240));
  // In flow, the footer changed the row's height and the box's width, which
  // made the transcript shift while hovering rows during a scroll. It stays
  // absolute, but inside a bottom strip the box reserves for it: out of flow,
  // out of the reply's way, and still part of the hover target.
  check('the footer stays out of the layout',
    bubbleCss.includes('[data-ccf-bubble] [data-ccf-msg-actions]{position:absolute;top:auto;bottom:0'),
    bubbleCss.slice(0, 220));
  check('the box reserves a strip for the footer',
    bubbleCss.includes('padding-bottom:22px'),
    bubbleCss.slice(0, 220));
  check('the footer survives the pointer leaving briefly',
    bubbleCss.includes("[data-ccf-bubble-box][data-ccf-actions-hold='1'] [data-ccf-msg-actions]"),
    bubbleCss.slice(0, 260));

  // ---- syncing again does not duplicate them -----------------------------
  ctx.window.__ccfBubbles.sync();
  ctx.window.__ccfBubbles.sync();
  check('a second sync adds no duplicates',
    ctx.actions.querySelectorAll('[data-ccf-userbtn]').length === 2,
    String(ctx.actions.querySelectorAll('[data-ccf-userbtn]').length));

  // ---- React replacing the container drops them; the next sync restores --
  const copy = buttonOf(ctx, 'copy');
  const expand = buttonOf(ctx, 'expand');
  ctx.actions.removeChild(copy);
  ctx.actions.removeChild(expand);
  ctx.window.__ccfBubbles.sync();
  check('a re-rendered action row gets the buttons back',
    !!buttonOf(ctx, 'copy') && !!buttonOf(ctx, 'expand'));

  // ---- copy ---------------------------------------------------------------
  let c2 = transcript({ text: 'keep this prompt', showMore: true, attachments: true });
  buttonOf(c2, 'copy').dispatch('click');
  await new Promise((r) => setImmediate(r));
  check('copy puts the prompt on the clipboard', c2.copied.length === 1 && c2.copied[0] === 'keep this prompt',
    JSON.stringify(c2.copied));
  check('copy drops the official Show more and the attachments row',
    !/Show more|image\.png/.test(c2.copied[0] || ''), JSON.stringify(c2.copied));
  check('copy says so on the button',
    buttonOf(c2, 'copy').getAttribute('data-ccf-copied') === '1' &&
    buttonOf(c2, 'copy').getAttribute('aria-label') === 'Copied');
  c2.timers.forEach((f) => f());
  check('and returns to the copy label', !buttonOf(c2, 'copy').getAttribute('data-ccf-copied') &&
    buttonOf(c2, 'copy').getAttribute('aria-label') === 'Copy prompt');

  // ---- expand -------------------------------------------------------------
  // Overflow is measured by the sync pass (never on hover, where a read would
  // force layout in the middle of a scroll).
  let c3 = transcript({ long: true });
  check('a prompt that scrolls inside its cap offers expand',
    c3.user.getAttribute('data-ccf-overflow') === '1', c3.user.getAttribute('data-ccf-overflow'));
  buttonOf(c3, 'expand').dispatch('click');
  check('expand lifts the cap', c3.user.getAttribute('data-ccf-expanded') === '1' &&
    buttonOf(c3, 'expand').getAttribute('aria-label') === 'Collapse prompt');
  buttonOf(c3, 'expand').dispatch('click');
  check('and collapses back', c3.user.getAttribute('data-ccf-expanded') === '0' &&
    buttonOf(c3, 'expand').getAttribute('aria-label') === 'Expand prompt');

  let c4 = transcript({});
  check('a prompt that fits does not offer expand',
    c4.user.getAttribute('data-ccf-overflow') === '0', c4.user.getAttribute('data-ccf-overflow'));

  // ---- rows that are not prompts ----------------------------------------
  let c5 = transcript({
    summary: true,
    text: 'This session is being continued from a previous conversation that ran out of context.',
  });
  check('the compaction summary is left alone',
    c5.user.getAttribute('data-ccf-summary') === '0' &&
    c5.user.getAttribute('data-ccf-bubble') === null && !buttonOf(c5, 'copy'));
  // Skipping `stickyHeader_` rows left every prompt unstyled in the real view;
  // the class is on every prompt row, not just a pinned one.
  let c6 = transcript({});
  check('a prompt carrying the official stickyHeader class is styled',
    c6.user.getAttribute('data-ccf-bubble') === '1' && !!buttonOf(c6, 'copy'));

  // ---- a prompt without the official trigger still hugs its text ---------
  let c7 = transcript({});
  c7.actions.removeChild(c7.trigger);
  c7.user.removeAttribute('data-ccf-bubble');
  c7.inner.removeAttribute('data-ccf-bubble-box');
  c7.actions.removeAttribute('data-ccf-msg-actions');
  c7.window.__ccfBubbles.sync();
  check('without the official menu the bubble is still restyled and has no footer',
    c7.user.getAttribute('data-ccf-bubble') === '1' &&
    c7.inner.getAttribute('data-ccf-bubble-box') === '1' &&
    !c7.actions.getAttribute('data-ccf-msg-actions'));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
