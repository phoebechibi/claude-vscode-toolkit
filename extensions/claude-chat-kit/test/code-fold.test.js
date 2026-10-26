// Long code blocks fold behind their language + line-count header. Runs the
// real Chat Polish bundle against a small DOM.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const BUNDLE = path.join(__dirname, '.artifacts', 'chat-polish.js');
const code = fs.readFileSync(BUNDLE, 'utf8');

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

// ---- DOM -------------------------------------------------------------------
class Elem {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = cls || '';
    this.attrs = {};
    this.dataset = {};
    this.handlers = {};
    this._text = '';
    this.innerHTML = '';
    this.tabIndex = -1;
    this.title = '';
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
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    if (!e.target) e.target = this;
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (match(n, sel)) return n;
    return null;
  }
  querySelector(sel) {
    if (sel.indexOf(':scope') === 0) {
      const rest = sel.replace(/^:scope\s*>\s*/, '');
      return this.children.find((c) => match(c, rest)) || null;
    }
    return this.querySelectorAll(sel)[0] || null;
  }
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
  set textContent(v) { this._text = String(v); this.children = []; this.innerHTML = ''; }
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
function lineBlock(lines, lang) {
  const msg = new Elem('div');
  msg.setAttribute('data-testid', 'assistant-message');
  const wrapper = new Elem('div', 'codeBlockWrapper_abc123');
  const copy = new Elem('button', 'copyButton_CEmTFw');
  const pre = new Elem('pre');
  const el = new Elem('code', 'language-' + lang);
  el.textContent = Array.from({ length: lines }, (_, i) => 'const v' + i + ' = ' + i + ';').join('\n');
  pre.appendChild(el);
  wrapper.appendChild(copy);
  wrapper.appendChild(pre);
  msg.appendChild(wrapper);
  return { msg, wrapper, pre, code: el, copy };
}

function scenario(blocks) {
  const body = new Elem('body');
  const head = new Elem('head');
  for (const b of blocks) body.appendChild(b.msg);
  const document = {
    body,
    head,
    documentElement: head,
    createElement: (t) => new Elem(t),
    getElementById: (id) => head.children.find((c) => c.getAttribute('id') === id) || null,
    addEventListener: () => {},
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
  };
  const timers = { intervals: [] };
  const window = { addEventListener: () => {} };
  const sandbox = {
    window,
    document,
    console,
    setTimeout: (f) => { f(); return 0; },
    setInterval: (f) => { timers.intervals.push(f); return timers.intervals.length; },
    requestAnimationFrame: (f) => { f(); return 1; },
    MutationObserver: class { observe() {} },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { body, head, timers, window };
}

const again = (ctx) => ctx.timers.intervals[0]();
const styles = (ctx) => ctx.head.children.map((c) => c.textContent).join('');

(() => {
  const long = lineBlock(30, 'ts');
  const short = lineBlock(5, 'ts');
  const unknown = lineBlock(25, 'zig');
  const ctx = scenario([long, short, unknown]);

  // ---- long blocks fold ---------------------------------------------------
  check('a 30-line block starts folded',
    long.wrapper.classList.contains('cc-folded') && long.wrapper.dataset.ccCode === '0',
    long.wrapper.className);
  const label = long.wrapper.querySelector(':scope > .cc-codelabel');
  check('the header carries the language and the line count',
    label && label.textContent === 'TypeScript · 30 lines', label && label.textContent);
  check('the header is the toggle, and says so',
    label.getAttribute('role') === 'button' && label.getAttribute('aria-expanded') === 'false' &&
    label.tabIndex === 0, label.getAttribute('aria-expanded'));
  check('the fold is a max-height rule on the pre, not deleted code',
    /\.cc-foldable\.cc-folded pre\{max-height:calc\(1\.55em \* 12 \+ 23px\)/.test(styles(ctx)) &&
    long.pre.children.length === 1,
    String(styles(ctx).length) + ' bytes of css');

  // ---- a short block is left alone ---------------------------------------
  const shortLabel = short.wrapper.querySelector(':scope > .cc-codelabel');
  check('a 5-line block keeps just its language label',
    shortLabel.textContent === 'TypeScript' && !short.wrapper.classList.contains('cc-foldable'),
    shortLabel.textContent);

  // ---- unknown grammars fold too -----------------------------------------
  const unknownLabel = unknown.wrapper.querySelector(':scope > .cc-codelabel');
  check('an unknown grammar still shows its fence label and size',
    unknownLabel.textContent === 'zig · 25 lines' && unknown.wrapper.classList.contains('cc-folded'),
    unknownLabel.textContent);

  // ---- clicking opens and closes -----------------------------------------
  label.dispatch('click');
  check('clicking the header opens the block',
    !long.wrapper.classList.contains('cc-folded') && long.wrapper.dataset.ccCode === '1' &&
    label.getAttribute('aria-expanded') === 'true', label.getAttribute('aria-expanded'));
  label.dispatch('click');
  check('clicking again folds it back',
    long.wrapper.classList.contains('cc-folded') && label.getAttribute('aria-expanded') === 'false');

  label.dispatch('keydown', { key: 'Enter' });
  check('Enter opens it as well', long.wrapper.dataset.ccCode === '1');

  // ---- a re-scan keeps what the reader chose ------------------------------
  again(ctx);
  check('a later pass does not re-fold an opened block',
    long.wrapper.dataset.ccCode === '1' && !long.wrapper.classList.contains('cc-folded'),
    long.wrapper.className);
  const labels = long.wrapper.querySelectorAll('.cc-codelabel');
  check('the header is not duplicated by repeat passes', labels.length === 1, String(labels.length));

  // ---- highlighted tokens get the theme hook ------------------------------
  check('a highlighted block carries the hljs class the theme vars hang off',
    long.code.classList.contains('hljs') && /hljs-keyword/.test(long.code.innerHTML),
    long.code.className);

  // ---- the copy button is untouched --------------------------------------
  check('the official copy button is left in place', long.copy.parentNode === long.wrapper);

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
