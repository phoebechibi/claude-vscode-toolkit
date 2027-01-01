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
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  get classList() {
    const list = this.className.split(/\s+/).filter(Boolean);
    return { contains: (c) => list.indexOf(c) >= 0 };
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
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f, cap) { (this.handlers[(cap ? 'capture:' : '') + t] = this.handlers[(cap ? 'capture:' : '') + t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    if (!e.target) e.target = this;
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  click() {
    const path = [];
    for (let n = this; n; n = n.parentNode) path.unshift(n);
    const e = { target: this, bubbles: true, preventDefault: () => {}, stopPropagation: () => {} };
    for (const n of path) {
      for (const f of ((n.handlers && n.handlers['capture:click']) || []).slice()) f(e);
    }
    for (let i = path.length - 1; i >= 0; i--) {
      const hs = path[i].handlers && path[i].handlers.click;
      for (const f of (hs || []).slice()) f(e);
    }
  }
  querySelector(sel) { return walk(this, (n) => n !== this && matches(n, sel))[0] || null; }
  querySelectorAll(sel) { return walk(this, (n) => n !== this && matches(n, sel)); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
}

function matches(node, sel) {
  if (!node || node.tagName === undefined) return false;
  if (sel.indexOf('[') === 0) {
    const body = sel.slice(1, -1);
    const star = body.indexOf('*=');
    if (star >= 0) {
      const want = body.slice(star + 2).replace(/^['"]|['"]$/g, '');
      return String(node.className).indexOf(want) >= 0;
    }
    // A bare [attr] selector asks whether the attribute is set at all.
    return body in node.attrs;
  }
  return false;
}

function walk(root, pred, out = []) {
  if (pred(root)) out.push(root);
  for (const c of root.children) walk(c, pred, out);
  return out;
}

// ---- fixtures --------------------------------------------------------------
function toolRow(opts) {
  const o = opts || {};
  const root = new Elem('div', 'root_ZUQaOA');
  const summary = new Elem('summary', 'toolSummary_ZUQaOA');
  const name = new Elem('span', 'toolName_ZUQaOA');
  const nameText = new Elem('span', 'toolNameText_ZUQaOA');
  nameText.textContent = o.name || 'Read';
  name.appendChild(nameText);
  summary.appendChild(name);
  root.appendChild(summary);
  if (o.body !== null) {
    const body = new Elem('div', 'toolBody_ZUQaOA');
    const grid = new Elem('div', 'toolBodyGrid_ZUQaOA');
    if (o.rows) {
      // The way the official view paints a labelled record: "IN" beside the
      // command, "OUT" beside what it wrote.
      for (const r of o.rows) {
        const row = new Elem('div', 'toolBodyRow_ZUQaOA');
        const label = new Elem('div', 'toolBodyRowLabel_ZUQaOA');
        label.textContent = r.label;
        const content = new Elem('div', 'toolBodyRowContent_ZUQaOA');
        content.textContent = r.text;
        row.appendChild(label);
        row.appendChild(content);
        grid.appendChild(row);
      }
    } else {
      grid.textContent = o.body === undefined ? 'src/a.ts · 120 lines' : o.body;
    }
    body.appendChild(grid);
    root.appendChild(body);
    return { root, summary, body };
  }
  return { root, summary, body: null };
}

function scenario(rows, opts) {
  const o = opts || {};
  const body = new Elem('body');
  const box = new Elem('div', 'messagesContainer_abc');
  body.appendChild(box);
  for (const r of rows) box.appendChild(r.root);
  const head = new Elem('head');
  const document = {
    readyState: 'complete',
    body,
    head,
    createElement: (t) => new Elem(t),
    createElementNS: (ns, t) => new Elem(t),
    addEventListener: () => {},
    querySelectorAll: (sel) => walk(body, (n) => matches(n, sel)),
    querySelector: (sel) => walk(body, (n) => matches(n, sel))[0] || null,
  };
  const timers = { intervals: [] };
  const window = { __ccCfCardInstalled: false, innerWidth: 800, innerHeight: 900, addEventListener: () => {} };
  if (o.toolRows === false) window.__ccfToolRows = false;
  const sandbox = {
    window, document, console,
    setTimeout: () => 0,
    setInterval: (f) => { timers.intervals.push(f); return timers.intervals.length; },
    MutationObserver: class { observe() {} },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN, isFinite,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { body, box, document, timers, window };
}

const styles = (ctx) => ctx.document.head.children.map((c) => c._text || '').join('');

(() => {
  // ---- a finished tool call collapses to one line --------------------------
  const read = toolRow({ body: 'src/a.ts · 120 lines' });
  const running = toolRow({ name: 'Bash', body: null });
  let ctx = scenario([read, running]);
  ctx.timers.intervals[0]();

  check('a finished tool call is collapsed by default',
    read.root.getAttribute('data-ccf-tool') === '0', read.root.getAttribute('data-ccf-tool'));
  check('the body is hidden by a style rule, not deleted',
    /\[data-ccf-tool='0'\] [^{]*toolBody_'\][^}]*display:none!important/.test(styles(ctx)) &&
    read.root.children.length === 2,
    String(read.root.children.length));
  check('no caret sits in front of the header — the rail mark owns that slot',
    !read.summary.children.some((c) => c.attrs && c.attrs.class === 'ccf-tool-caret'),
    JSON.stringify(read.summary.children.map((c) => c.attrs && c.attrs.class)));
  check('the header becomes a real button',
    read.summary.attrs.role === 'button' && read.summary.tabIndex === 0 &&
    read.summary.attrs['aria-expanded'] === 'false');
  const preview = read.summary.children.find((c) => c.className === 'ccf-tool-preview');
  check('no preview text is added — the host summary already says what ran',
    !preview,
    preview && preview.textContent);
  check('a tool still running is left alone',
    running.root.getAttribute('data-ccf-tool') === null, String(running.root.getAttribute('data-ccf-tool')));

  // ---- click opens the full record ----------------------------------------
  read.summary.dispatch('click', { target: read.summary });
  check('clicking opens the body', read.root.getAttribute('data-ccf-tool') === '1' &&
    read.summary.attrs['aria-expanded'] === 'true');
  read.summary.dispatch('keydown', { key: 'Enter' });
  check('Enter toggles it back', read.root.getAttribute('data-ccf-tool') === '0');
  read.summary.dispatch('keydown', { key: ' ' });
  check('Space opens it too', read.root.getAttribute('data-ccf-tool') === '1');

  // ---- a re-render keeps what the reader opened ---------------------------
  const again = toolRow({ body: 'src/a.ts · 120 lines' });
  ctx.box.appendChild(again.root);
  ctx.timers.intervals[0]();
  check('a re-rendered row comes back open', again.root.getAttribute('data-ccf-tool') === '1',
    again.root.getAttribute('data-ccf-tool'));
  const other = toolRow({ body: 'src/b.ts · 8 lines' });
  ctx.box.appendChild(other.root);
  ctx.timers.intervals[0]();
  check('a different row still starts collapsed', other.root.getAttribute('data-ccf-tool') === '0');

  // ---- idempotent ---------------------------------------------------------
  ctx.timers.intervals[0]();
  ctx.timers.intervals[0]();
  const carets = walk(ctx.body, (n) => n.attrs && n.attrs.class === 'ccf-tool-caret');
  check('re-running the pass adds no carets at all', carets.length === 0, String(carets.length));

  // ---- the setting turns it off -------------------------------------------
  const off = toolRow({ body: 'src/c.ts' });
  ctx = scenario([off], { toolRows: false });
  ctx.timers.intervals[0]();
  check('compactToolRows=false leaves rows untouched',
    off.root.getAttribute('data-ccf-tool') === null &&
    !off.summary.children.some((c) => c.className === 'ccf-tool-caret'),
    String(off.root.getAttribute('data-ccf-tool')));

  // ---- a labelled record (Bash: "IN" beside the command) -------------------
  // The row keeps the host's own summary; the record still folds behind it.
  const bash = toolRow({
    name: 'Bash',
    rows: [
      { label: 'IN', text: "cat > /tmp/cardgap.js <<'EOF'\nconst fs=require('fs');" },
      { label: 'OUT', text: 'written 40 bytes' },
    ],
  });
  ctx = scenario([bash]);
  ctx.timers.intervals[0]();
  check('the labelled record is collapsed by default',
    bash.root.getAttribute('data-ccf-tool') === '0',
    String(bash.root.getAttribute('data-ccf-tool')));
  const sheet0 = styles(ctx);
  check('no preview rule survives in the stylesheet',
    !/ccf-tool-preview|data-ccf-haspv/.test(sheet0), 'stylesheet');
  check('the single-line rule is keyed to the duration',
    /data-ccf-ms\][^{]*toolSummary_[^{]*\{[^}]*display:flex[^}]*align-items:baseline/.test(sheet0),
    sheet0.match(/data-ccf-ms[^{]*toolSummary_[^{]*\{[^}]*\}/)?.[0]);

  // ---- the expanded record: colour instead of the IN/OUT words ------------
  const ioRows = walk(bash.body, (n) => n !== bash.body && String(n.className).indexOf('toolBodyRow_') >= 0);
  check('record rows are tagged with what their label says',
    ioRows.length === 2 &&
      ioRows[0].getAttribute('data-ccf-io') === 'in' &&
      ioRows[1].getAttribute('data-ccf-io') === 'out',
    ioRows.map((r) => r.getAttribute('data-ccf-io')).join(','));
  const sheet = styles(ctx);
  check('the label is hidden and the colours carry the distinction',
    /\[data-ccf-io\] > \[class\*='toolBodyRowLabel_'\]\{display:none\}/.test(sheet) &&
      /\[data-ccf-io='in'\][^{]*\{[^}]*color:var\(--vscode-foreground/.test(sheet) &&
      /\[data-ccf-io='out'\][^{]*\{[^}]*color:var\(--app-secondary-foreground/.test(sheet) &&
      /inputRow_[^{]*::before\{[^}]*content:"\$"/.test(sheet),
    'stylesheet');

  // ---- the fold covers the whole record, not only the output --------------
  // Current builds wrap one call's output in a `toolBody_` element that is
  // not always the header's sibling (the new look's engine frame sits
  // between them), so the hide rule reaches it as a descendant, and it
  // covers the whole wrapper — the old input-grid exclusion let `edit`/`bash`
  // arrive expanded.
  check('a folded call hides its whole record, wherever the wrapper sits',
    sheet.indexOf("[data-ccf-tool='0'] [class*='toolBody_']{display:none!important}") >= 0 &&
      !/\[data-ccf-tool='0'\] [^{]*toolBody_'\]:not\('toolBodyGrid_'\}/.test(sheet),
    sheet.match(/\[data-ccf-tool='0'\] [^{]*toolBody_'\][^}]*\}/)?.[0]);

  // ---- two calls that open identically must not share their state ---------
  // The signature is the row's text, not the 90-character preview: two edits
  // whose previews agree used to collide, and a fresh row came back open.
  const twinA = toolRow({ name: 'Edit', body: 'src/a.ts · 3 lines' });
  const twinB = toolRow({ name: 'Edit', body: 'src/a.ts · 3 lines' });
  let twins = scenario([twinA, twinB]);
  twins.timers.intervals[0]();
  twinA.summary.dispatch('click', {});
  check('a row opened by the reader stays open alone',
    twinA.root.getAttribute('data-ccf-tool') === '1' && twinB.root.getAttribute('data-ccf-tool') === '0',
    twinA.root.getAttribute('data-ccf-tool') + '/' + twinB.root.getAttribute('data-ccf-tool'));
  // The fold state is session-scoped: a row the reader had left folded in the
  // old session must not come back open in the new one. The pass only dresses
  // a root the first time it tags it, so the reset has to drop the tag too.
  const twinC = toolRow({ name: 'Edit', body: 'src/a.ts · 3 lines' });
  let switchCtx = scenario([twinC]);
  // An empty start only answers "no session yet"; the id arrives on the next
  // pass, which is the switch this suite is about.
  switchCtx.window.__ccChannelId = 'chan-a';
  switchCtx.timers.intervals[0]();
  twinC.summary.dispatch('click', {});
  if (twinC.root.getAttribute('data-ccf-tool') !== '1') {
    console.log('note   fixture: click did not open the row — '
      + String(twinC.root.getAttribute('data-ccf-tool')));
  }
  switchCtx.window.__ccChannelId = 'chan-b';
  switchCtx.timers.intervals[0]();
  check('the tagged row is released when the session changes',
    twinC.root.getAttribute('data-ccf-tool') === null,
    twinC.root.getAttribute('data-ccf-tool'));
  switchCtx.timers.intervals[0]();
  check('a channel switch forgets what the old session had open',
    twinC.root.getAttribute('data-ccf-tool') === '0',
    twinC.root.getAttribute('data-ccf-tool'));

  // ---- the host's own command fold moves together with our row ------------
  // New-look Bash rows carry a host fold control ("N lines, command and
  // output") that hides the record with `hidden`. Opening our row alone used
  // to leave that attribute set, so the record stayed invisible until the
  // host's control was clicked too.
  const hostRow = toolRow({ name: 'Bash', rows: [
    { label: 'IN', text: 'npm test' },
    { label: 'OUT', text: 'ok' },
  ] });
  const foldCtl = new Elem('div', 'secondaryLine_mLrg7g');
  foldCtl.setAttribute('role', 'button');
  foldCtl.setAttribute('aria-expanded', 'false');
  const foldContent = new Elem('span', 'content_mLrg7g');
  const foldMark = new Elem('span');
  foldMark.setAttribute('data-command-fold', '');
  foldMark.textContent = '12 lines';
  foldContent.appendChild(foldMark);
  foldCtl.appendChild(foldContent);
  hostRow.root.insertBefore(foldCtl, hostRow.body);
  hostRow.body.setAttribute('hidden', '');
  hostRow.body.setAttribute('data-command-shut', '');
  let hostOpen = false;
  foldCtl.addEventListener('click', () => {
    hostOpen = !hostOpen;
    foldCtl.setAttribute('aria-expanded', hostOpen ? 'true' : 'false');
    if (hostOpen) {
      hostRow.body.removeAttribute('hidden');
      hostRow.body.removeAttribute('data-command-shut');
    } else {
      hostRow.body.setAttribute('hidden', '');
      hostRow.body.setAttribute('data-command-shut', '');
    }
  });
  const hostCtx = scenario([hostRow]);
  hostCtx.timers.intervals[0]();
  check('the host command fold starts shut and our row starts folded',
    !hostOpen && hostRow.root.getAttribute('data-ccf-tool') === '0');

  hostRow.summary.dispatch('click', { target: hostRow.summary });
  check('opening our row also opens the host command fold',
    hostRow.root.getAttribute('data-ccf-tool') === '1' && hostOpen &&
    foldCtl.getAttribute('aria-expanded') === 'true' &&
    !hostRow.body.getAttribute('hidden'),
    'hostOpen=' + hostOpen + ' aria=' + foldCtl.getAttribute('aria-expanded'));
  hostRow.summary.dispatch('click', { target: hostRow.summary });
  check('closing our row also closes the host command fold',
    hostRow.root.getAttribute('data-ccf-tool') === '0' && !hostOpen &&
    hostRow.body.getAttribute('hidden') !== null);

  foldCtl.click();
  check('clicking the host fold opens our row too',
    hostOpen && hostRow.root.getAttribute('data-ccf-tool') === '1' &&
    hostRow.summary.attrs['aria-expanded'] === 'true',
    'hostOpen=' + hostOpen + ' tool=' + hostRow.root.getAttribute('data-ccf-tool'));
  foldCtl.click();
  check('clicking the host fold again folds our row back',
    !hostOpen && hostRow.root.getAttribute('data-ccf-tool') === '0' &&
    hostRow.summary.attrs['aria-expanded'] === 'false');

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
