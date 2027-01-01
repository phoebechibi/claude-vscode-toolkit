// The rail marks and the counted fold sentence. The suite pins the scan's
// cost model as much as its output: a mutation may only measure the rows it
// mounted, a settled pass measures nothing, and a batch of rect reads has to
// finish before the first style write. That model is what keeps expanding a
// collapsed tool group from stalling on a long transcript.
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

// The host draws its own chevron on both fold-row variants and swaps it with
// the open state (right when collapsed, down when expanded). The mark layer
// must leave that chevron alone; only the tool row's own fold, which the host
// has no icon for, borrows the gutter glyph and turns it.
check('the host fold chevron is not hidden',
  !/svg:not\(\.cc-mark\)\{display:none!important\}/.test(code));
check('the host fold chevron takes the gutter slot',
  code.includes('[class*="collapsibleToolCallsHeader_"] > svg:not(.cc-mark){\n  position:absolute;'));
check('the gutter chevron is not drawn over the host fold rows',
  code.includes(
    ':not([data-testid="focus-fold-row"]):not([class*="collapsibleToolCallsHeader_"]):hover:before',
  ));
// The new look draws a hollow ring for a cut-short result and a glow under the
// working dot; resetting only the dot's size left both painting in the gutter.
check('the official dot loses its ring and glow, not only its size',
  /\[class\*="timelineMessage_"\]\:before\{\s*content:"";\s*width:0;height:0;\s*border:0!important;\s*box-shadow:none!important;/
    .test(code));
// A row's indent inside an open group comes from the host's --dot-shift,
// which is only set on modules that indent (and is 0 elsewhere). A hard-coded
// 16px put the glyph and the hover arrow on top of the row's own label.
check('the mark follows the host indent, never a guess of its own',
  /\[class\*="timelineMessage_"\] \.cc-mark\{[^}]*left:var\(--dot-shift,0px\)/.test(code) &&
  !code.includes('[data-in-fold] .cc-mark{') &&
  !/[^{}]*\.cc-mark[^{}]*\{\s*left:16px/.test(code));
// The new-look step rows moved to a class family that no longer carries
// position:relative, so absolute glyphs and the measured line offset were
// resolving against the messages column instead of the row.
check('the new look row owns its gutter column',
  /body\[data-look="new"\] \[class\*="timelineMessage_"\]\{[^}]*position:relative/.test(code));
// The fold-row glyph stays in flow in BOTH looks. Every absolute variant
// tried in the new look (measured offset, fixed dot slot) put the glyph
// outside the row's paint containment on restored group rows and the icon
// vanished in the real view. In flow the row lays it out itself, so it
// cannot be clipped.
check('the new look fold-row glyph is in flow',
  /body\[data-look="new"\] \[data-testid="focus-fold-row"\] > \.cc-mark,[^{]*\{\s*position:static;/.test(code) &&
  !/body\[data-look="new"\] [^{}]*focus-fold-row[^{}]*\.cc-mark[^{}]*\{[^}]*position:absolute/.test(code),
  'fold-row mark rules');
// The glyph cancels the row's base 20px pad only; the host's --dot-shift
// stays on the row, so a nested group's glyph and label both move in 16px.
check('the fold-row pad follows the host indent',
  /body\[data-look="new"\] [^{]*focus-fold-row[^{]*\{[^}]*padding-left:calc\(20px \+ var\(--dot-shift,0px\)\)/
    .test(code));
// The connector line must run through the glyph. The step module's rail sits
// at 6px, but fold rows kept the old look's 12px line, and a nested group's
// 16px --dot-shift moved the glyph while the line stayed — measured with the
// real newLook.css, the glyph centre was 6.5 (top level) and 22.5 (nested)
// against a line at 12. The rail now follows the host's own indent.
check('the new look rail follows the glyph column',
  /body\[data-look="new"\] \[class\*="timelineMessage_"\]:after\{[^}]*left:calc\(6px \+ var\(--dot-shift,0px\)\)/
    .test(code));
// A working group's fold row carries [role][data-words], and the host sizes
// its svg with margin-inline-start -13px at specificity (0,4,1) — higher than
// our (0,3,2) rule, so the glyph sat 7px right of the rail in the real view
// (live probe: centre 13.5 vs line at 6) while the stub, which lacked the
// attribute, measured clean. The booster repeats the host's condition.
check('the data-words fold row keeps its gutter margin',
  /body\[data-look="new"\] \[data-testid="focus-fold-row"\]\[role\]\[data-words\] > \.cc-mark,[^{]*\{\s*margin:0 7px 0 -20px/
    .test(code));
// The new-look fold row used to hide its glyph on hover so the host chevron
// could take the slot, but that chevron never painted in this look: the
// gutter went empty under the pointer. The new-look group keeps its mark.
check('the new look fold-row glyph never hides on hover',
  /body\[data-look="new"\] \[data-testid="focus-fold-row"\]:hover > \.cc-mark,[^{]*\{\s*visibility:visible/.test(code));
check('the gutter chevron turns on an open tool row',
  code.includes(':has([data-ccf-tool="1"]):hover:before'));
// A thinking row has no gutter arrow to swap in; hiding the glyph on hover
// just left an empty slot.
check('hovering a thinking row keeps its glyph',
  !code.includes('[data-cc-row]:hover .cc-mark') &&
  !code.includes('[data-cc-row]:focus-within .cc-mark'));
// A fold row's glyph is in flow, so hiding it with display would take its
// 13px box away and shift the label: the row jumped under the pointer.
check('the fold-row glyph hides without giving up its slot',
  /:focus-within \.cc-mark\{visibility:hidden\}/.test(code) &&
  !/timelineMessage_"\][^}]*:hover \.cc-mark[^}]*display:none/.test(code));
// The host fold rows size their own icon with `svg{height:1em;margin-left:.2em}`.
// The height loses to the mark rule's specificity, the margin did not: the
// failed fold row's error glyph sat ~3px right of every other mark.
check('the gutter mark resets the host fold-row svg margin',
  /\[class\*="timelineMessage_"\] \.cc-mark\{[^}]*margin:0/.test(code));
// The fold sentence is written INTO React's own text nodes, never through
// `textContent`. The new look renders a fold row's words as several children
// (one text node per part, `<i>` nodes for line counts and outcomes); React
// deletes each of those by reference on its next render, so a textContent
// write detached them all and the following render threw
// "Failed to execute 'removeChild' on 'Node': The node to be removed is not a
// child of this node", replacing the whole chat with the error panel.
check('the fold sentence goes into React text nodes, not textContent',
  code.includes('writeTextInPlace(label, sentence)') &&
  !/label\.textContent\s*=\s*sentence/.test(code) &&
  !/child\.textContent\s*=\s*""/.test(code),
  'label writes');

// ---- DOM -------------------------------------------------------------------
const order = []; // "r" per rect read, "w" per --cc-mark-top write
let rects = 0;

const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

// A real text node: React keeps a reference to each one and deletes it by
// reference, so the suite has to hold text as nodes rather than as a string
// on the element. `nodeValue` is writable — that is what the fold sentence
// relies on.
class TextNode {
  constructor(v, owner) {
    this.nodeType = 3;
    this._v = String(v);
    this.parentNode = owner || null;
    this.children = [];
  }
  get nodeValue() { return this._v; }
  set nodeValue(v) { this._v = String(v); }
  get textContent() { return this._v; }
  set textContent(v) { this._v = String(v); }
}

class Elem {
  constructor(tag, cls) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.textNode = null;
    this.parentNode = null;
    this.className = cls || '';
    this.attrs = {};
    this.handlers = {};
    this.tabIndex = -1;
    this.title = '';
    this.rectTop = 0;
    this.rectHeight = 20;
    this.style = {
      top: '',
      _map: {},
      setProperty(k, v) {
        this._map[k] = String(v);
        if (k === '--cc-mark-top') order.push('w');
      },
      getPropertyValue(k) {
        return this._map[k] || '';
      },
    };
    const self = this;
    this.dataset = new Proxy({}, {
      set(t, k, v) {
        t[k] = String(v);
        self.attrs['data-' + kebab(k)] = String(v);
        return true;
      },
      get(t, k) { return t[k]; },
    });
  }
  get firstChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode; }
  get classList() {
    const self = this;
    return {
      contains: (c) => self.className.split(/\s+/).indexOf(c) >= 0,
      add: (...cs) => { for (const c of cs) if (!self.classList.contains(c)) self.className = (self.className + ' ' + c).trim(); },
      remove: (...cs) => { self.className = self.className.split(/\s+/).filter((x) => cs.indexOf(x) < 0).join(' '); },
      toggle: (c, force) => {
        const has = self.classList.contains(c);
        const want = force === undefined ? !has : !!force;
        if (want && !has) self.classList.add(c);
        if (!want && has) self.classList.remove(c);
        return want;
      },
    };
  }
  // Like the browser: element and text children share one childNodes list,
  // and removing a node React does not own is exactly what threw in the view.
  get childNodes() {
    return this.textNode ? [this.textNode, ...this.children] : this.children.slice();
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) {
    // Browser semantics: text nodes and elements are both children, and
    // removing a node this element does not own is the view's crash.
    if (c === this.textNode) {
      this.textNode = null;
      c.parentNode = null;
      return c;
    }
    const i = this.children.indexOf(c);
    if (i < 0) {
      const err = new Error("Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.");
      err.name = 'NotFoundError';
      throw err;
    }
    this.children.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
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
  getBoundingClientRect() {
    rects++;
    order.push('r');
    return { top: this.rectTop, height: this.rectHeight, left: 0, right: 100, width: 100 };
  }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (matchPart(n, sel)) return n;
    return null;
  }
  matches(sel) { return matchPart(this, sel); }
  querySelector(sel) {
    if (sel.indexOf(':scope') === 0) {
      const rest = sel.replace(/^:scope\s*>\s*/, '');
      return this.children.find((c) => matchPart(c, rest)) || null;
    }
    return this.querySelectorAll(sel)[0] || null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (matchPart(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  // `textContent = x` in the DOM detaches every child, text nodes included.
  // The suite models that faithfully so a write that strands a node React
  // still holds is caught here and not only in the view.
  set textContent(v) {
    this.children = [];
    this.textNode = String(v) ? new TextNode(v, this) : null;
  }
  get textContent() {
    return (this.textNode ? this.textNode.nodeValue : '') +
      this.children.map((c) => c.textContent).join('');
  }
}

const pieces = new Map();
function atom(part) {
  if (pieces.has(part)) return pieces.get(part);
  let tag = null;
  let rest = part;
  const t = /^([a-zA-Z][\w-]*|\*)/.exec(rest);
  if (t) {
    tag = t[1] === '*' ? null : t[1].toUpperCase();
    rest = rest.slice(t[0].length);
  }
  const tests = [];
  const re = /\.([\w-]+)|\[([\w-]+)(?:(\*?)=("([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  let x;
  while ((x = re.exec(rest))) {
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
  const fn = (n) => !!n && n.nodeType === 1 && (!tag || n.tagName === tag) && tests.every((t) => t(n));
  pieces.set(part, fn);
  return fn;
}

const value = (n, attr) =>
  attr === 'class' ? n.className : attr in n.attrs ? n.attrs[attr] : null;

function matchPart(node, selector) {
  for (const part of selector.split(',')) {
    const steps = part.trim().split(/\s+/);
    if (steps.length === 1) {
      if (atom(steps[0])(node)) return true;
      continue;
    }
    if (!atom(steps[steps.length - 1])(node)) continue;
    let i = steps.length - 2;
    let p = node.parentNode;
    while (i >= 0 && p) {
      if (atom(steps[i])(p)) i--;
      p = p.parentNode;
    }
    if (i < 0) return true;
  }
  return false;
}

// ---- fixture ---------------------------------------------------------------
function toolRow(name, cls) {
  const row = new Elem('div', 'timelineMessage_x ' + (cls || 'dotSuccess_x'));
  const text = new Elem('span', 'toolNameText_x');
  text.textContent = name;
  row.appendChild(text);
  return { row, text };
}

function thinkingRow() {
  const row = new Elem('div', 'timelineMessage_x dotSuccess_x');
  const toggle = new Elem('span', 'thinkingToggle_x');
  toggle.textContent = 'Thought for 2s';
  row.appendChild(toggle);
  return { row, toggle };
}

function foldRow(fold) {
  const row = new Elem('div', 'timelineMessage_x dotSuccess_x collapsibleToolCallsHeader_x');
  const label = new Elem('label');
  label.textContent = 'Explored';
  const span = new Elem('span');
  span.textContent = String(fold.toolCallCount);
  row.appendChild(label);
  row.appendChild(span);
  // React keeps its props on the DOM node; the collapsed header's fold list
  // sits on an ancestor's props, indexed by the row's header position.
  row['__reactFiber$test'] = {
    memoizedProps: {},
    return: { memoizedProps: { folds: [fold] }, return: null },
  };
  return { row, label, span };
}

// The new look's fold label: the host composes the words from the run itself.
// A text node per part, an `<i>` for the line counts, and one `<i>` per
// outcome. React keeps a reference to every one of them, and it is that shape
// a `textContent` write used to strand.
function newLookFoldRow(fold) {
  const row = new Elem('div', 'timelineMessage_x dotSuccess_x focusFoldRow_x');
  row.setAttribute('data-testid', 'focus-fold-row');
  const label = new Elem('label');
  const part = new TextNode('Read 1 file', label);
  const lines = new Elem('i');
  lines.appendChild(new TextNode(' +12', lines));
  const failed = new Elem('i');
  failed.setAttribute('data-failed', '');
  failed.appendChild(new TextNode(' 2 failed', failed));
  label.textContent = '';
  label.textNode = part;
  label.appendChild(lines);
  label.appendChild(failed);
  row.appendChild(label);
  row['__reactFiber$test'] = {
    memoizedProps: { fold },
    return: null,
  };
  return { row, label, part, lines, failed };
}

// A thinking-only focus fold row: the host's `aot` prints "Thought for Ns"
// when the fold holds no tool_use (thinkingOnly), and the row is the same
// focus-fold-row div with the fold on its React fiber.
function thinkingFoldRow(fold) {
  const row = new Elem('div', 'timelineMessage_x focusFoldRow_x');
  row.setAttribute('data-testid', 'focus-fold-row');
  const label = new Elem('label');
  label.textContent = 'Thought for 1s';
  row.appendChild(label);
  row['__reactFiber$test'] = {
    memoizedProps: { fold },
    return: null,
  };
  return { row, label };
}

// A prose row: an assistant message that is only text, so the host renders
// the markdown root and no tool name, thinking toggle or fold. New-look reply
// rows add [data-says] (and drop their gutter); narration rows do not.
function proseRow(attr) {
  const row = new Elem('div', 'timelineMessage_x message_x dotSuccess_x');
  row.setAttribute('data-testid', 'assistant-message');
  if (attr) row.setAttribute(attr, '');
  const root = new Elem('span', 'root_x');
  const p = new Elem('p');
  p.textContent = '好，提交 Wave 1（含 1.1 / 1.2）';
  root.appendChild(p);
  row.appendChild(root);
  return { row, root, p };
}

function scenario(parts) {
  const body = new Elem('body');
  const head = new Elem('head');
  const box = new Elem('div', 'messagesContainer_x');
  body.appendChild(box);
  for (const p of parts) box.appendChild(p);
  const document = {
    body,
    head,
    documentElement: head,
    createElement: (t) => new Elem(t),
    createElementNS: (_ns, t) => new Elem(t),
    createTextNode: (v) => new TextNode(v),
    getElementById: (id) => head.children.find((c) => c.getAttribute('id') === id) || null,
    addEventListener: () => {},
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
  };
  const timers = { intervals: [] };
  const frames = [];
  let onMutate = null;
  let lineObserver = null;
  class MutationObserver {
    constructor(cb) { onMutate = cb; }
    observe() {}
    takeRecords() { return []; }
  }
  // The viewport observer: production measures a row only once it comes near
  // the viewport. Every fixture row counts as visible, so the suite can still
  // assert exact rect counts.
  class IntersectionObserver {
    constructor(cb) { this.cb = cb; this.targets = []; lineObserver = this; }
    observe(el) { this.targets.push(el); }
    unobserve(el) { this.targets = this.targets.filter((t) => t !== el); }
    disconnect() { this.targets = []; }
  }
  const window = { addEventListener: () => {} };
  const sandbox = {
    window,
    document,
    console,
    setTimeout: (f) => { f(); return 0; },
    setInterval: (f) => { timers.intervals.push(f); return timers.intervals.length; },
    // Like a real frame: callbacks queue and run together on the next tick,
    // so three mutations in one task still produce one scan.
    requestAnimationFrame: (f) => { frames.push(f); return frames.length; },
    MutationObserver,
    IntersectionObserver,
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt,
    isNaN, isFinite, Set, WeakSet, Map, Proxy,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const runFrames = () => {
    const due = frames.splice(0, frames.length);
    for (const f of due) f(0);
  };
  const intersectAll = () => {
    if (!lineObserver) return;
    const rows = lineObserver.targets.splice(0, lineObserver.targets.length);
    if (!rows.length) return;
    lineObserver.cb(rows.map((target) => ({ isIntersecting: true, target })));
  };
  // One frame of scan work: what mutations schedule, then the viewport
  // callback that queues the visible rows, then the flush frame.
  const settle = () => {
    runFrames();
    intersectAll();
    runFrames();
  };
  return {
    body, box, head, document, timers, window, frames,
    runFrames, settle, intersectAll,
    mutate: (records) => onMutate(records),
  };
}

const marks = (row) => row.children.filter((c) => c.tagName === 'SVG' && c.className.indexOf('cc-mark') >= 0);
const settle = (ctx) => { ctx.timers.intervals[0](); ctx.settle(); };

(() => {
  const fold = {
    messages: [{
      msg: {
        type: 'assistant',
        content: [
          { content: { type: 'tool_use', name: 'Bash', input: {} } },
          { content: { type: 'tool_use', name: 'Bash', input: {} } },
          { content: { type: 'tool_use', name: 'Read', input: { file_path: '/tmp/a.ts' } } },
        ],
      },
    }],
    toolCallCount: 3,
    errorCount: 0,
  };
  const plain = toolRow('Read');
  const think = thinkingRow();
  const header = foldRow(fold);
  const ctx = scenario([plain.row, think.row, header.row]);
  // Boot tags the rows and hands them to the viewport observer; nothing is
  // measured until the observer says a row is near.
  check('boot does not force layout to place the marks',
    rects === 0 && order.join('') === '', String(rects));
  ctx.intersectAll();
  ctx.runFrames();

  // ---- boot ---------------------------------------------------------------
  check('a tool row is tagged with what ran and gets one glyph',
    plain.row.dataset.ccTool === 'read' && marks(plain.row).length === 1,
    plain.row.dataset.ccTool + ' / ' + marks(plain.row).length);
  check('the fold sentence replaces the count',
    header.label.textContent === 'ran 2 commands, Read 1 file' &&
    header.span.textContent === '',
    JSON.stringify([header.label.textContent, header.span.textContent]));
  check('the fold row carries its family glyph',
    header.row.dataset.ccTool === 'bash' &&
    marks(header.row).length === 1 &&
    /cc-mark\b/.test(marks(header.row)[0].getAttribute('class') || ''),
    header.row.dataset.ccTool);
  check('the thinking row gets its own mark',
    think.row.dataset.ccRow === 'think' && marks(think.row).length === 1);
  check('boot measures every mark once per row, reads before writes',
    order.join('') === 'rrrrrrwww', order.join(''));

  // ---- a settled pass does no measuring at all ---------------------------
  // This is the regression guard for the old scan: it re-measured every tool
  // row on every pass, so a long transcript forced a layout per row.
  rects = 0;
  order.length = 0;
  settle(ctx);
  settle(ctx);
  check('a full pass over a settled transcript reads no layout',
    rects === 0, String(rects) + ' rects');
  check('and writes no line offset either', order.join('') === '', order.join(''));
  check('repeat passes do not duplicate marks or labels',
    marks(plain.row).length === 1 && marks(header.row).length === 1 &&
    header.label.textContent === 'ran 2 commands, Read 1 file');

  // ---- mounting rows measures only what was mounted ----------------------
  const fresh = [toolRow('Bash'), toolRow('Grep'), toolRow('Edit')];
  for (const f of fresh) ctx.box.appendChild(f.row);
  rects = 0;
  order.length = 0;
  ctx.mutate([{
    type: 'childList',
    target: ctx.box,
    addedNodes: fresh.map((f) => f.row),
    removedNodes: [],
  }]);
  ctx.runFrames();
  check('a mount below the viewport measures nothing yet', rects === 0, String(rects));
  ctx.intersectAll();
  ctx.runFrames();
  check('a mount measures two rects for each new row and no old one',
    rects === 6, String(rects));
  check('all rect reads finish before the first offset write',
    order.join('') === 'rrrrrrwww', order.join(''));
  check('the mounted rows are tagged in that same pass',
    fresh.every((f) => f.row.dataset.ccTool) &&
    fresh.every((f) => marks(f.row).length === 1));

  // ---- a state flip repaints the glyph without measuring -----------------
  plain.row.className = 'timelineMessage_x dotProgress_x';
  rects = 0;
  order.length = 0;
  ctx.mutate([{
    type: 'attributes',
    target: plain.row,
    addedNodes: [],
    removedNodes: [],
  }]);
  ctx.runFrames();
  ctx.intersectAll();
  ctx.runFrames();
  const plainMark = marks(plain.row)[0];
  check('a running row swaps to the spinner glyph',
    plainMark && /cc-mark-run/.test(plainMark.getAttribute('class') || ''),
    plainMark && plainMark.getAttribute('class'));
  check('the repaint does not force a layout', rects === 0, String(rects));

  // ---- a re-render that drops the glyph brings it back -------------------
  plainMark.remove();
  rects = 0;
  ctx.mutate([{
    type: 'childList',
    target: plain.row,
    addedNodes: [],
    removedNodes: [{ nodeType: 1 }],
  }]);
  ctx.runFrames();
  ctx.intersectAll();
  ctx.runFrames();
  check('a stripped mark is rebuilt and measured once',
    marks(plain.row).length === 1 && rects === 2,
    marks(plain.row).length + ' / ' + rects);

  // ---- Skill and MCP rows: the printed name is not the tool name ---------
  // A Skill row prints the skill's own name ("code-review") and " skill"
  // beside it; an MCP row prints a humanised server and "[tool]". Neither
  // matches the raw tool name, so the glyph comes from the fiber's
  // props.name / props.content.name.
  const skillRow = toolRow('code-review');
  skillRow.row['__reactFiber$test'] = {
    memoizedProps: { name: 'Skill' },
    return: null,
  };
  const mcpRow = toolRow('github [list issues]');
  mcpRow.row['__reactFiber$test'] = {
    memoizedProps: {},
    return: {
      memoizedProps: { content: { type: 'tool_use', name: 'mcp__github__list_issues' } },
      return: null,
    },
  };
  const noFiber = toolRow('some-unknown-tool');
  const ctx2 = scenario([skillRow.row, mcpRow.row, noFiber.row]);
  ctx2.intersectAll();
  ctx2.runFrames();
  check('a Skill row gets the skill glyph from its raw tool name',
    skillRow.row.dataset.ccTool === 'skill' && marks(skillRow.row).length === 1,
    skillRow.row.dataset.ccTool + ' / ' + marks(skillRow.row).length);
  check('an MCP row gets the plug glyph from its mcp__ name',
    mcpRow.row.dataset.ccTool === 'mcp' && marks(mcpRow.row).length === 1,
    mcpRow.row.dataset.ccTool + ' / ' + marks(mcpRow.row).length);
  check('a row with no recognizable name stays mark-less',
    !noFiber.row.dataset.ccTool && marks(noFiber.row).length === 0,
    noFiber.row.dataset.ccTool);

  // ---- the new look's multi-child label survives a React re-render -------
  // The regression this guards: the fold sentence was written with
  // `label.textContent = sentence`, which detached the host's own text node
  // and `<i>` children in one go. React deletes those by reference on its
  // next render, so the first one it reached was already gone and
  // removeChild threw — the panel replaced the whole chat with
  // "Something went wrong. Reload the window to continue."
  const nl = newLookFoldRow({
    messages: [{
      msg: {
        type: 'assistant',
        content: [{ content: { type: 'tool_use', name: 'Read', input: { file_path: '/tmp/a.ts' } } }],
      },
    }],
    toolCallCount: 1,
    errorCount: 0,
  });
  const ctx3 = scenario([nl.row]);
  ctx3.intersectAll();
  ctx3.runFrames();
  check('the new-look label prints the counted sentence',
    nl.label.textContent === 'Read 1 file',
    JSON.stringify(nl.label.textContent));
  let deletion = null;
  try {
    // What React does on its next render: delete every node it rendered.
    for (const node of [nl.part, nl.lines, nl.failed]) nl.label.removeChild(node);
  } catch (e) {
    deletion = e;
  }
  check('every node React rendered is still deletable after the sentence',
    deletion === null,
    deletion && deletion.message);

  // ---- thinking-only folds and prose rows get matching glyphs -------------
  // The new-look "Thought for 1s" row is a focus fold row whose fold holds no
  // tool_use: foldSentence returned null and sentenceMark had no family word
  // to match, so the row kept a bare gutter. A prose row (assistant message
  // that is only text) likewise had no tool name, thinking toggle or fold.
  // The thinking fold gets the brain, the prose row the speech bubble.
  const thought = thinkingFoldRow({
    messages: [{
      msg: { type: 'assistant', content: [{ content: { type: 'thinking', thinking: 'hmm' } }] },
    }],
    toolCallCount: 0,
    errorCount: 0,
    thinkingOnly: true,
    thinkingMillis: 1000,
  });
  const say = proseRow();
  const reply = proseRow('data-says');
  const ctx4 = scenario([thought.row, say.row, reply.row]);
  ctx4.intersectAll();
  ctx4.runFrames();
  check('a thinking-only fold row gets the brain glyph and keeps its label',
    thought.row.dataset.ccRow === 'think' &&
    marks(thought.row).length === 1 &&
    marks(thought.row)[0].dataset.ccKind === 'think' &&
    thought.label.textContent === 'Thought for 1s',
    thought.row.dataset.ccRow + ' / ' + marks(thought.row).length + ' / ' +
      thought.label.textContent);
  check('a prose row gets the speech-bubble glyph',
    say.row.dataset.ccRow === 'say' &&
    marks(say.row).length === 1 &&
    marks(say.row)[0].dataset.ccKind === 'say',
    say.row.dataset.ccRow + ' / ' + marks(say.row).length);
  check('a new-look reply row (data-says) has no gutter and stays bare',
    !reply.row.dataset.ccRow && marks(reply.row).length === 0,
    reply.row.dataset.ccRow);

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
