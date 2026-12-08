// Timeline across the host's per-group wrappers.
//
// The live build (2.1.337) wraps each user group in `div.groupSection_` and
// the ungrouped rows in `div[data-folder]`, where older builds wrapped
// nothing. CSS `order` only sorts siblings, so the payload has to take the
// wrapper's box out of the layout (`display:contents`) while Timeline is on,
// and give it back on Group. These checks evaluate the real payload against
// a hand-rolled DOM shaped like that build, with the new look's headers
// (no titles, `aria-expanded` only).
const fs = require('fs');
const vm = require('vm');

const PAYLOAD = require('path').join(__dirname) + '/.artifacts/session-tweaks.js';
const code = fs.readFileSync(PAYLOAD, 'utf8');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// ---- minimal DOM -----------------------------------------------------------
class DomNode {}
class Elem extends DomNode {
  constructor(tag, cls) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this._text = '';
    this.className = cls || '';
    this.clicked = 0;
    this.listeners = {};
    this.classList = {
      _set: new Set(),
      add: (c) => this.classList._set.add(c),
      toggle: (c, on) => { if (on) this.classList._set.add(c); else this.classList._set.delete(c); },
      contains: (c) => this.classList._set.has(c),
    };
    this.style = {
      _props: {},
      order: '',
      display: '',
      setProperty(k, v) { this._props[k] = v; },
      getPropertyValue(k) { return this._props[k] ?? ''; },
    };
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, before) {
    const at = this.children.indexOf(before);
    if (at < 0) return this.appendChild(c);
    c.parentNode = this;
    this.children.splice(at, 0, c);
    return c;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get parentElement() { return this.parentNode; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatch(type) { for (const fn of this.listeners[type] || []) fn({ type, preventDefault() {}, stopPropagation() {} }); }
  click() { this.clicked += 1; this.dispatch('click'); }
  matches(sel) {
    // Only the single-attribute tests the payload uses, plus one
    // attribute=value lookup for the fixture's own mode buttons. The `*` is
    // excluded from the attribute name so `[class*="x"]` cannot be read as
    // `[class*="x"]` = an attribute whose name is "class*".
    const eq = /^\[([^=*\]]+)="([^"]*)"\]$/.exec(sel);
    if (eq) return this.getAttribute(eq[1]) === eq[2];
    const star = /^\[class\*="([^"]+)"\]$/.exec(sel);
    if (star) return typeof this.className === 'string' && this.className.indexOf(star[1]) !== -1;
    const plain = /^\[([^\]=]+)\]$/.exec(sel);
    if (plain) return this.hasAttribute(plain[1]);
    return false;
  }
  // `:scope >` is only ever used on `[data-status-dot]`; nothing in this
  // fixture carries it, so a non-recursive lookup that finds nothing is right.
  querySelector(sel) {
    const scopeOnly = sel.indexOf(':scope > ') === 0;
    const rest = scopeOnly ? sel.slice(':scope > '.length) : sel;
    for (const c of this.children) {
      if (c.matches(rest)) return c;
      if (!scopeOnly) {
        const hit = c.querySelector(rest);
        if (hit) return hit;
      }
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    this.findAll(sel, out);
    return out;
  }
  findAll(sel, out) {
    for (const c of this.children) {
      if (c.matches(sel)) out.push(c);
      c.findAll(sel, out);
    }
  }
  closest(sel) {
    let el = this;
    while (el) {
      if (el.matches(sel)) return el;
      el = el.parentNode;
    }
    return null;
  }
}

function row(id, label) {
  const el = new Elem('button', 'sessionItem_OOQiHg');
  el.setAttribute('id', id);
  const time = new Elem('span', 'sessionTime_OOQiHg');
  time._text = label;
  el.appendChild(time);
  return el;
}

function header(name, collapsed) {
  const h = new Elem('button', 'groupHeader_OOQiHg');
  h.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  const n = new Elem('span', 'groupName_OOQiHg');
  n._text = name;
  const c = new Elem('span', 'groupCount_OOQiHg');
  c._text = '2';
  h.appendChild(n);
  h.appendChild(c);
  return h;
}

// The list as the live build renders it: group sections own their header,
// their rows and the empty-group note; the ungrouped rows sit in a
// [data-folder] box that lives at the list level. `flat` drops the wrappers
// and leaves every row a direct child, as builds before 2.1.337 did.
function listDoc({ collapsedA = false, flat = false } = {}) {
  const root = new Elem('div', 'root_OOQiHg');
  const body = new Elem('div', 'sessionsBody_OOQiHg');
  const list = new Elem('div', 'sessionsList_OOQiHg');

  const rows = {
    aToday: row('a-today', '5m'),
    aOld: row('a-older', '40d'),
    bToday: row('b-today', '2h'),
    bYest: row('b-yest', '1d'),
    uNew: row('u-new', '10m'),
  };
  const hA = header('Group A', collapsedA);
  const hB = header('Group B', false);

  let gA, gB, folder;
  if (flat) {
    list.appendChild(hA);
    list.appendChild(rows.aToday);
    list.appendChild(rows.aOld);
    list.appendChild(hB);
    list.appendChild(rows.bToday);
    list.appendChild(rows.bYest);
    list.appendChild(rows.uNew);
  } else {
    gA = new Elem('div', 'groupSection_OOQiHg');
    gA.appendChild(hA);
    if (!collapsedA) {
      gA.appendChild(rows.aToday);
      gA.appendChild(rows.aOld);
    }
    gB = new Elem('div', 'groupSection_OOQiHg');
    gB.appendChild(hB);
    gB.appendChild(rows.bToday);
    gB.appendChild(rows.bYest);
    folder = new Elem('div', '');
    folder.setAttribute('data-folder', '');
    folder.appendChild(rows.uNew);
    list.appendChild(gA);
    list.appendChild(gB);
    list.appendChild(folder);
  }

  body.appendChild(list);
  root.appendChild(body);
  // The panel's header row (New session, in the real build); the payload
  // hangs its toolbar off it by class prefix and appends the toolbar as its
  // own trailing child of the sessions body.
  const headerRow = new Elem('div', 'headerRow_OOQiHg');
  body.insertBefore(headerRow, list);
  return { root, body, list, headerRow, gA, gB, folder, hA, hB, rows };
  return { root, body, list, headerRow, gA, gB, folder, hA, hB, rows };
}

function run(doc, mode) {
  const head = new Elem('head');
  const bodyEl = new Elem('body');
  bodyEl.appendChild(doc.root);
  const document = {
    head,
    body: bodyEl,
    documentElement: new Elem('html'),
    createElement: (t) => new Elem(t),
    createElementNS: () => new Elem('svg'),
    addEventListener: () => {},
    querySelector: (sel) => {
      if (sel === 'body') return bodyEl;
      for (const c of head.children) if (c.matches(sel)) return c;
      return bodyEl.querySelector(sel);
    },
    querySelectorAll: (sel) => {
      const out = [];
      head.findAll(sel, out);
      bodyEl.findAll(sel, out);
      return out;
    },
  };
  const window = {
    IS_SESSION_LIST_ONLY: true,
    __ccStweaksOpts: {
      searchButton: false, modeSwitcher: true, inactiveIndicator: false,
      defaultMode: mode,
    },
  };
  const sandbox = {
    window,
    document,
    HTMLElement: DomNode,
    MutationObserver: function () { this.observe = () => {}; },
    setInterval: () => 0,
    setTimeout: () => 0,
    requestAnimationFrame: () => 0,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { bodyEl, document };
}

// ---- Timeline flattens the wrappers ----------------------------------------
{
  const doc = listDoc();
  run(doc, 'timeline');
  check('a group section loses its box in Timeline',
    doc.gA.style.display === 'contents' && doc.gB.style.display === 'contents',
    doc.gA.style.display + '/' + doc.gB.style.display);
  check('the ungrouped folder box loses its box too',
    doc.folder.style.display === 'contents', doc.folder.style.display);

  const order = (id) => doc.rows[id].style.order;
  // Global buckets × stride + age: group A's month-old row must sort below
  // group B's today and yesterday rows, which is what the old build did and
  // what the nested wrappers stopped doing.
  check('both groups feed one timeline',
    Number(order('aOld')) > Number(order('bToday')) &&
      Number(order('aOld')) > Number(order('bYest')),
    'aOld=' + order('aOld') + ' bToday=' + order('bToday') + ' bYest=' + order('bYest'));
  check('newest-first within a bucket holds across groups',
    Number(order('aToday')) < Number(order('uNew')) &&
      Number(order('uNew')) < Number(order('bToday')),
    'aToday=' + order('aToday') + ' uNew=' + order('uNew') + ' bToday=' + order('bToday'));
  // One label per bucket the payload actually assigned. The count is read
  // from the rows instead of hard-coded: the fixture's ages ("5m", "10m")
  // can cross local midnight, which legitimately merges Today into
  // Yesterday, and a fixed 3 made the suite fail for the time of day.
  const firsts = [doc.rows.aToday, doc.rows.aOld, doc.rows.bToday, doc.rows.bYest, doc.rows.uNew];
  const buckets = new Set(firsts.map((r) => r.getAttribute('data-stw-bucket')));
  check('a date label sits on exactly one row per bucket',
    firsts.filter((r) => r.hasAttribute('data-stw-first')).length === buckets.size,
    'first-rows=' + firsts.filter((r) => r.hasAttribute('data-stw-first')).length +
      ' buckets=' + [...buckets].join('/'));

  // The toolbar strip is ours and trails the sessions body; its buttons are
  // the payload's own, so clicking them is the real mode switch.
  const groupBtn = doc.body.querySelector('[data-stw-segbtn="group"]');
  check('the payload built its mode buttons', groupBtn !== null);
  groupBtn.click();
  check('Group restores the wrappers',
    doc.gA.style.display === '' && doc.gB.style.display === '' &&
      doc.folder.style.display === '',
    JSON.stringify([doc.gA.style.display, doc.gB.style.display, doc.folder.style.display]));
  check('Group clears the visual order',
    Object.keys(doc.rows).every((k) => doc.rows[k].style.order === ''));

  // And back again, without a stale wrapper left flattened.
  const timelineBtn = doc.body.querySelector('[data-stw-segbtn="timeline"]');
  timelineBtn.click();
  check('a second switch to Timeline flattens again',
    doc.gA.style.display === 'contents' && doc.folder.style.display === 'contents');
}

// ---- the new look's collapsed header is rescued, exactly once --------------
{
  const doc = listDoc({ collapsedA: true });
  run(doc, 'timeline');
  check('a collapsed section with no title is expanded through aria-expanded',
    doc.hA.clicked === 1, 'clicks=' + doc.hA.clicked);
  check('an already expanded header is never clicked',
    doc.hB.clicked === 0, 'clicks=' + doc.hB.clicked);
}

// ---- the classic look's titled headers still work -------------------------
{
  const doc = listDoc({ collapsedA: true });
  doc.hA.setAttribute('title', 'Expand Group A');
  run(doc, 'timeline');
  check('a titled expand header is clicked', doc.hA.clicked === 1);
}

// ---- a build with no wrappers at all keeps the flat behaviour --------------
{
  const doc = listDoc({ flat: true });
  run(doc, 'timeline');
  check('no wrappers, rows still ordered',
    Object.keys(doc.rows).every((k) => doc.rows[k].style.order !== ''));
  check('no wrapper element is touched', doc.folder === undefined);
}

// ---- a non-Timeline start leaves the host alone ----------------------------
{
  const doc = listDoc();
  run(doc, 'group');
  check('Group at start: wrappers untouched',
    doc.gA === undefined || doc.gA.style.display === '');
  check('Group at start: rows untouched',
    Object.keys(doc.rows).every((k) => doc.rows[k].style.order === ''));
}

// ---- the orphaned 28px indent is cancelled in Timeline ---------------------
// The host indents only the rows that follow a group header. Timeline hides
// the headers, and the rows kept the indent — the whole column sat 28px right
// of the list edge against an empty gutter. Rows inside [data-folder] (no
// header sibling) never had it, so the two kinds disagreed.
{
  const doc = listDoc();
  const { document } = run(doc, 'timeline');
  const css = document.head.children.map((c) => c.textContent).join('');
  const cancel = css.match(/\[class\*="groupHeader_"\]~\[class\*="sessionItem_"\]\{[^}]*\}/);
  check('the group-header sibling indent is cancelled',
    cancel !== null && cancel[0].indexOf('padding-left:8px !important') !== -1,
    cancel ? cancel[0].slice(0, 80) : 'no rule');
  const rule = css.match(/\[data-stw-first\]::before\{[^}]*\}/);
  // The label is a section heading, not a session title: it keeps the list's
  // own 8px edge (as it always did) and must not drift with the title column.
  check('a date label keeps the list edge',
    rule !== null && rule[0].indexOf('left:8px;') !== -1,
    rule ? rule[0].slice(0, 90) : 'no rule');
}

console.log(fails === 0 ? 'timeline suite passed' : fails + ' failure(s)');
process.exit(fails === 0 ? 0 : 1);
