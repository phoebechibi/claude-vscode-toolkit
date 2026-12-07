// "Edit & rewind this turn" — injected into the official message-actions menu,
// plus the draft that comes back after the view reloads.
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
class Elem {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = cls || '';
    this.attrs = {};
    this.style = {};
    this.handlers = {};
    this._text = '';
    this.tabIndex = -1;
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
  box.scrollTop = 0;
  body.appendChild(box);

  const assistant = new Elem('div', 'message_abc');
  assistant.setAttribute('data-transcript-message', '1');
  assistant.setAttribute('data-bookmark-uuid', 'anchor-uuid');
  assistant.textContent = 'the reply before the prompt';
  box.appendChild(assistant);

  const user = new Elem('div', 'message_abc userMessageContainer_abc');
  user.setAttribute('data-transcript-message', '1');
  const actions = new Elem('div', 'container_abc');
  const popup = new Elem('div', 'popup_abc');
  // The official build renamed the entry in 2.1.337; the fixture follows the
  // bundle it ships against. `forkLabel: null` covers a menu with no fork
  // option at all, and other strings cover wording that changes again.
  const fork = new Elem('button', 'popupOption_abc');
  if (o.forkLabel !== null) {
    const forkText = new Elem('span', 'optionText_abc');
    forkText.textContent = o.forkLabel || 'Fork session from here';
    fork.appendChild(forkText);
    popup.appendChild(fork);
  }
  if (o.extraOptions) {
    for (const label of o.extraOptions) {
      const extra = new Elem('button', 'popupOption_abc');
      const extraText = new Elem('span', 'optionText_abc');
      extraText.textContent = label;
      extra.appendChild(extraText);
      popup.appendChild(extra);
    }
  }
  actions.appendChild(popup);
  user.appendChild(actions);
  const prompt = new Elem('div', 'userMessage_abc');
  prompt.textContent = 'please explian this';
  user.appendChild(prompt);
  box.appendChild(user);

  const composer = new Elem('div', 'messageInput_abc');
  composer.setAttribute('contenteditable', 'true');
  body.appendChild(composer);

  const store = new Map();
  const calls = { rewind: [], reload: 0, restart: 0, toast: [], reloadMessages: 0, loadOpt: null, loadingAtCall: 'unset' };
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
    createRange: () => ({ selectNodeContents() {}, setStart() {}, setEnd() {} }),
    execCommand: () => false,
  };
  const window = {
    __ccCfCardInstalled: false,
    innerWidth: 800,
    innerHeight: 900,
    addEventListener: () => {},
    __ccChannelId: 'channel-1',
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
  };
  if (o.rewind !== false) {
    window.__ccRewind = (session, at) => {
      calls.rewind.push({ session, at });
      return o.result === 'fail'
        ? Promise.resolve({ ok: false, error: 'that message is no longer in the transcript' })
        : Promise.resolve({ ok: true, droppedBytes: 10 });
    };
  }
  window.__ccSession = {
    // The real session caches its first load promise here forever, which is
    // why a second loadFromServer() is a no-op unless this is cleared.
    loadingPromise: 'settled',
    restartClaude() {
      calls.restart++;
      return Promise.resolve();
    },
    loadFromServer(opt) {
      calls.reloadMessages++;
      calls.loadOpt = opt;
      calls.loadingAtCall = this.loadingPromise;
      return Promise.resolve();
    },
  };
  if (o.noReload) delete window.__ccSession.loadFromServer;
  if (o.disabled) window.__ccfRewind = false;
  if (o.noSession) delete window.__ccSession;
  const location = { reload: () => { calls.reload++; } };
  const sandbox = {
    window, document, location, console,
    setTimeout: (f) => { f(); return 0; },
    clearTimeout: () => {},
    setInterval: () => 0,
    MutationObserver: class { observe() {} },
    Event: class { constructor(t, o) { this.type = t; this.bubbles = !!(o && o.bubbles); } },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  vm.createContext(sandbox);
  if (o.draft !== undefined) {
    store.set('ccf.rewindDraft', JSON.stringify(o.draft));
  }
  vm.runInContext(code, sandbox);
  return { body, box, user, popup, composer, store, calls, document, window };
}

const ours = (ctx) => ctx.popup.children.find((c) => String(c.textContent).indexOf('Edit & rewind') === 0);
const labelOf = (node) => (node && node.children[0] ? node.children[0].textContent : '');

(async () => {
  // ---- the menu gains one entry -------------------------------------------
  let ctx = transcript({});
  check('the menu gets an edit entry before the official fork',
    ctx.popup.children.length === 2 && labelOf(ours(ctx)) === 'Edit & rewind this turn',
    ctx.popup.children.map(labelOf).join(' | '));
  check('the injected entry keeps the official look',
    ours(ctx).className === 'popupOption_abc', ours(ctx).className);
  check('the entry is the first option, above the official fork',
    labelOf(ctx.popup.children[0]) === 'Edit & rewind this turn', labelOf(ctx.popup.children[0]));
  check('the official entry keeps the label the current bundle ships',
    labelOf(ctx.popup.children[1]) === 'Fork session from here', labelOf(ctx.popup.children[1]));

  // The old label (worth keeping: a build may still ship it) must also work.
  ctx = transcript({ forkLabel: 'Fork conversation from here' });
  check('the old official label still finds its menu',
    ctx.popup.children.length === 2 && labelOf(ours(ctx)) === 'Edit & rewind this turn',
    ctx.popup.children.map(labelOf).join(' | '));

  // A wording change must not remove the entry again: a menu whose fork
  // option is no longer spelled with "Fork" still gets it, above the first
  // official option.
  ctx = transcript({ forkLabel: 'Branch this conversation' });
  check('a renamed official option still gets the entry above it',
    ctx.popup.children.length === 2 && labelOf(ctx.popup.children[0]) === 'Edit & rewind this turn' &&
      labelOf(ctx.popup.children[1]) === 'Branch this conversation',
    ctx.popup.children.map(labelOf).join(' | '));

  // The real 2.1.337 menu has three entries; ours goes above the fork one (the
  // first), and the other official entries stay below.
  ctx = transcript({ extraOptions: ['Rewind code to here', 'Fork session and rewind code'] });
  check('the full official menu gains one entry, above its fork',
    ctx.popup.children.length === 4 &&
      labelOf(ctx.popup.children[0]) === 'Edit & rewind this turn' &&
      labelOf(ctx.popup.children[1]) === 'Fork session from here',
    ctx.popup.children.map(labelOf).join(' | '));

  // A menu with no fork entry at all (only the official rewind options) still
  // gets the entry, above the first option.
  ctx = transcript({ forkLabel: null, extraOptions: ['Rewind code to here'] });
  check('a menu with no fork entry still gets the entry',
    ctx.popup.children.length === 2 &&
      labelOf(ctx.popup.children[0]) === 'Edit & rewind this turn' &&
      labelOf(ctx.popup.children[1]) === 'Rewind code to here',
    ctx.popup.children.map(labelOf).join(' | '));

  // ---- clicking asks before it does anything ------------------------------
  const dialogOf = (c) => c.body.children.find((n) => n.getAttribute('data-ccf-confirm') === '1');
  ours(ctx).dispatch('click');
  check('clicking asks for confirmation first',
    !!dialogOf(ctx) && ctx.calls.rewind.length === 0,
    dialogOf(ctx) ? 'dialog shown' : 'no dialog');
  const words = dialogOf(ctx) ? dialogOf(ctx).textContent : '';
  check('the dialog says what it will do',
    /leave the conversation/.test(words) && /not rolled back/.test(words), words.slice(0, 70) + '…');

  // ---- cancel leaves everything alone ------------------------------------
  const cancel = dialogOf(ctx).querySelectorAll('button').find((b) => b.textContent === 'Cancel');
  cancel.dispatch('click');
  await new Promise((r) => setImmediate(r));
  check('cancel closes it and touches nothing',
    !dialogOf(ctx) && ctx.calls.rewind.length === 0 && ctx.composer.textContent === '',
    String(ctx.calls.rewind.length));

  // ---- confirming performs the rewind ------------------------------------
  ours(ctx).dispatch('click');
  dialogOf(ctx).querySelector('[data-ccf-confirm-ok]').dispatch('click');
  await new Promise((r) => setImmediate(r));
  const call = ctx.calls.rewind[0];
  check('it asks the host to cut at the reply before the prompt',
    call && call.at === 'anchor-uuid' && call.session === 'channel-1', JSON.stringify(call));
  check('the session restarts instead of reloading a blank page',
    ctx.calls.restart === 1 && ctx.calls.reload === 0,
    'restart=' + ctx.calls.restart + ' reload=' + ctx.calls.reload);
  check('and the message list is rebuilt from the shortened file',
    ctx.calls.reloadMessages === 1, String(ctx.calls.reloadMessages));
  check('the cached load promise is cleared so the re-read actually happens',
    ctx.calls.loadingAtCall === undefined && ctx.calls.loadOpt && ctx.calls.loadOpt.retry === true,
    String(ctx.calls.loadingAtCall) + ' / ' + JSON.stringify(ctx.calls.loadOpt));
  const done = ctx.body.children.find((c) => c.getAttribute('data-ccf-toast') === '1');
  check('it reports the outcome when the turn is gone',
    done && /Turn rewound/.test(done.textContent), done && done.textContent);
  check('the prompt is waiting in the composer afterwards',
    ctx.composer.textContent === 'please explian this' && !ctx.store.has('ccf.rewindDraft'),
    JSON.stringify(ctx.composer.textContent));

  // ---- a refused rewind says so and keeps the draft cleared ---------------
  ctx = transcript({ result: 'fail' });
  ours(ctx).dispatch('click');
  dialogOf(ctx).querySelector('[data-ccf-confirm-ok]').dispatch('click');
  await new Promise((r) => setImmediate(r));
  const toast = ctx.body.children.find((c) => c.getAttribute('data-ccf-toast') === '1');
  check('a refused rewind surfaces the reason',
    toast && /no longer in the transcript/.test(toast.textContent), toast && toast.textContent);
  check('and does not restart or keep a stale draft',
    ctx.calls.restart === 0 && !ctx.store.has('ccf.rewindDraft'), String(ctx.calls.restart));

  // ---- without a session handle the cut is reported, not swallowed --------
  ctx = transcript({ noSession: true });
  ours(ctx).dispatch('click');
  dialogOf(ctx).querySelector('[data-ccf-confirm-ok]').dispatch('click');
  await new Promise((r) => setImmediate(r));
  const t2 = ctx.body.children.find((c) => c.getAttribute('data-ccf-toast') === '1');
  check('a missing session handle tells the reader to reload',
    t2 && /Reload the window/.test(t2.textContent), t2 && t2.textContent);

  // ---- a session that cannot re-read still restarts, with a caveat --------
  ctx = transcript({ noReload: true });
  ours(ctx).dispatch('click');
  dialogOf(ctx).querySelector('[data-ccf-confirm-ok]').dispatch('click');
  await new Promise((r) => setImmediate(r));
  const t3 = ctx.body.children.find((c) => c.getAttribute('data-ccf-toast') === '1');
  check('without a reload path it says the window has to be reopened',
    ctx.calls.restart === 1 && t3 && /reload the window to refresh/.test(t3.textContent),
    t3 && t3.textContent);

  // ---- the draft comes back into the composer -----------------------------
  ctx = transcript({ draft: { t: Date.now(), text: 'please explain this' } });
  check('after the reload the prompt is back in the composer',
    ctx.composer.textContent === 'please explain this', JSON.stringify(ctx.composer.textContent));
  check('the stash is consumed', !ctx.store.has('ccf.rewindDraft'));

  ctx = transcript({ draft: { t: Date.now() - 600000, text: 'stale' } });
  check('an old draft is dropped instead of typed into a new turn',
    ctx.composer.textContent === '' && !ctx.store.has('ccf.rewindDraft'),
    JSON.stringify(ctx.composer.textContent));

  // ---- the setting removes the entry --------------------------------------
  ctx = transcript({ disabled: true });
  check('rewindEdit=false leaves the menu alone',
    ctx.popup.children.length === 1 && labelOf(ours(ctx)) === '', String(ctx.popup.children.length));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
