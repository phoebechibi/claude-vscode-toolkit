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

// ---- minimal DOM -----------------------------------------------------------
class Elem {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.attrs = {};
    this.handlers = {};
    this.className = cls || '';
    this._text = '';
    this.tabIndex = -1;
  }
  get firstChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode; }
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
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    if (!e.target) e.target = this;
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  getBoundingClientRect() {
    return { top: this.top || 0, left: this.left || 0, width: this.w || 0, height: this.h || 0 };
  }
  querySelector(sel) { return walk(this, matcher(sel))[0] || null; }
  querySelectorAll(sel) { return walk(this, matcher(sel)); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
}

function matcher(sel) {
  let m = /^\[([\w-]+)\*=(['"]?)(.*?)\2\]$/.exec(sel);
  if (m) {
    const attr = m[1];
    const want = m[3];
    return (n) => value(n, attr).indexOf(want) >= 0;
  }
  m = /^\[([\w-]+)(?:=(['"]?)(.*?)\2)?\]$/.exec(sel);
  if (m) {
    const attr = m[1];
    const want = m[3];
    return (n) => {
      const v = value(n, attr);
      return want === undefined ? v !== '' : v === want;
    };
  }
  m = /^([a-z]+)\.([\w-]+)$/.exec(sel);
  if (m) {
    const tag = m[1].toUpperCase();
    const cls = m[2];
    return (n) => n.tagName === tag && String(n.className).split(/\s+/).indexOf(cls) >= 0;
  }
  return () => false;
}

// A class set through the constructor never reaches setAttribute.
const value = (n, attr) => String(attr === 'class' ? n.className : n.getAttribute(attr) || '');

function walk(root, pred, out = []) {
  for (const c of root.children) {
    if (pred(c)) out.push(c);
    walk(c, pred, out);
  }
  return out;
}

// ---- fixture ---------------------------------------------------------------
function scenario(opts) {
  const o = opts || {};
  const body = new Elem('body');
  const box = new Elem('div', 'messagesContainer_abc');
  box.clientHeight = o.height || 600;
  box.scrollHeight = o.total || 2000;
  box.scrollTop = o.scrollTop === undefined ? Math.max(0, box.scrollHeight - box.clientHeight) : o.scrollTop;
  box.top = 50;
  box.left = 100;
  box.w = 500;
  box.h = box.clientHeight;
  body.appendChild(box);
  const head = new Elem('head');
  const document = {
    readyState: 'complete',
    body,
    head,
    createElement: (t) => new Elem(t),
    createElementNS: (ns, t) => new Elem(t),
    addEventListener: () => {},
    querySelector: (sel) => walk(body, matcher(sel))[0] || null,
    querySelectorAll: (sel) => walk(body, matcher(sel)),
  };
  const timers = { intervals: [] };
  const window = { __ccCfCardInstalled: false, innerWidth: 800, innerHeight: 900, addEventListener: () => {} };
  const sandbox = {
    window, document, console,
    setTimeout: () => 0,
    setInterval: (f) => { timers.intervals.push(f); return timers.intervals.length; },
    MutationObserver: class { observe() {} },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { body, box, head, timers, window };
}

const tick = (ctx) => ctx.timers.intervals[0]();
const pill = (ctx) => ctx.body.children.find((c) => c.getAttribute('data-ccf-pill') === '1');
const label = (ctx) => {
  const p = pill(ctx);
  return p ? p.getAttribute('aria-label') : null;
};
const shown = (ctx) => {
  const p = pill(ctx);
  return !!p && p.getAttribute('data-ccf-on') === '1';
};

function addRow(ctx, opts) {
  const o = opts || {};
  const row = new Elem('div', o.cls || 'message_abc');
  row.setAttribute('data-transcript-message', '1');
  if (o.assistant) row.setAttribute('data-testid', 'assistant-message');
  row.textContent = o.text || 'hello';
  ctx.box.appendChild(row);
  return row;
}

(() => {
  // ---- a single long answer, scrolled up ---------------------------------
  let ctx = scenario({});
  addRow(ctx, { text: 'prompt one' });
  let row = addRow(ctx, { assistant: true, text: 'answer so far' });
  tick(ctx);
  check('the pill stays hidden at the bottom of the transcript', !shown(ctx), label(ctx) || '(hidden)');

  ctx.box.scrollTop = 0; // a screen and a half away from the bottom
  tick(ctx);
  check('scrolling up a screen brings the pill out', shown(ctx), label(ctx));
  check('with nothing new it reads as a jump, not a count',
    label(ctx) === 'jump to the latest', label(ctx));
  check('the button is a bare arrow, with no text of its own',
    pill(ctx).children.length === 1 && pill(ctx).textContent === '',
    String(pill(ctx).children.length) + ' child / ' + JSON.stringify(pill(ctx).textContent));
  check('without a composer to measure, it keeps 100px clear of the bottom',
    pill(ctx).style.left === '350px' && pill(ctx).style.top === '510px',
    pill(ctx).style.left + ' / ' + pill(ctx).style.top);
  check('it is a focusable button with a label',
    pill(ctx).getAttribute('role') === 'button' && pill(ctx).tabIndex === 0 &&
    pill(ctx).getAttribute('aria-label') === 'jump to the latest',
    pill(ctx).getAttribute('aria-label'));

  // ---- replies arrive while the reader is away ---------------------------
  addRow(ctx, { assistant: true, text: 'first new reply' });
  tick(ctx);
  check('one new reply is counted', label(ctx) === '1 new message — jump to the latest', label(ctx));
  check('the count marks the pill as having news',
    pill(ctx).getAttribute('data-ccf-new') === '1', pill(ctx).getAttribute('data-ccf-new'));
  addRow(ctx, { assistant: true, text: 'second new reply' });
  addRow(ctx, { assistant: true, text: 'third new reply' });
  tick(ctx);
  check('the count follows further replies', label(ctx) === '3 new messages — jump to the latest', label(ctx));

  // ---- clicking returns to the bottom ------------------------------------
  pill(ctx).dispatch('click');
  check('clicking jumps to the end of the transcript', ctx.box.scrollTop === ctx.box.scrollHeight,
    String(ctx.box.scrollTop));
  check('and the pill goes away', !shown(ctx) && pill(ctx).getAttribute('data-ccf-on') === '0',
    pill(ctx).getAttribute('data-ccf-on'));

  // ---- the threshold is one screen, not any nudge ------------------------
  ctx.box.scrollTop = 900; // 500px away: less than a screen
  tick(ctx);
  check('a small scroll away does not raise it', !shown(ctx), label(ctx) || '(hidden)');
  ctx.box.scrollTop = 0;
  tick(ctx);
  check('a full screen away raises it again', shown(ctx), label(ctx));

  // ---- Enter works too ---------------------------------------------------
  addRow(ctx, { assistant: true, text: 'fourth reply' });
  tick(ctx);
  pill(ctx).dispatch('keydown', { key: 'Enter' });
  check('Enter jumps back as well',
    ctx.box.scrollTop === ctx.box.scrollHeight && !shown(ctx), String(ctx.box.scrollTop));

  // ---- nothing to scroll -------------------------------------------------
  const short = scenario({ total: 600, scrollTop: 0 });
  addRow(short, { text: 'only a line' });
  tick(short);
  check('a short transcript never shows it', !shown(short), label(short) || '(hidden)');

  // ---- the composer covers the transcript's bottom -----------------------
  const withComposer = scenario({});
  const composer = new Elem('div', 'inputContainer_07S1Yg');
  composer.top = 520;
  composer.h = 80;
  withComposer.box.parentNode.appendChild(composer);
  addRow(withComposer, { text: 'prompt one' });
  addRow(withComposer, { assistant: true, text: 'answer' });
  withComposer.box.scrollTop = 0;
  tick(withComposer);
  check('the pill floats above the composer, not behind it',
    shown(withComposer) && pill(withComposer).style.top === '480px',
    pill(withComposer).style.top);

  // ---- styles ship with it ----------------------------------------------
  const css = ctx.head.children.map((c) => c._text || '').join('');
  check('the pill has its own style block',
    /\[data-ccf-pill\]\[data-ccf-on='1'\]\{display:flex\}/.test(css) &&
    /position:fixed/.test(css), String(css.length) + ' bytes');

  // ---- the new look draws its own back-to-bottom button -------------------
  // Both buttons sat above the composer and said the same thing; the pill is
  // the one that stands down, on the body's own mark.
  const look = scenario({});
  look.body.setAttribute('data-look', 'new');
  addRow(look, { text: 'prompt one' });
  addRow(look, { assistant: true, text: 'answer' });
  look.box.scrollTop = 0;
  tick(look);
  check('the new look gets the official button, not ours',
    !shown(look) && /body\[data-look='new'\] \[data-ccf-pill\]\{display:none!important\}/.test(css),
    label(look) || '(hidden)');
  check('the official button is not hidden or replaced',
    !/jump_\w+\{[^}]*display:none/.test(css), 'stylesheet');
  // Leaving the new look (a reload without the setting) brings it back. The
  // harness has no removeAttribute, so the attribute is dropped directly.
  look.body.setAttribute('data-look', 'old');
  look.box.scrollTop = 0;
  tick(look);
  check('the pill returns when the body drops the new look', shown(look), label(look));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
