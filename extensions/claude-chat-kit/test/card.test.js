const fs = require('fs');
class E {
  constructor(tag) { this.tagName = tag; this.children = []; this.style = {}; this.dataset = {}; this.attrs = {}; this._text = ''; this.parentNode = null; this.nextElementSibling = null; this.handlers = {}; this.classList = { contains: () => false }; }
  appendChild(c) { c.parentNode = this; this.children.push(c); this.sync(); return c; }
  insertBefore(c, ref) { c.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); this.sync(); return c; }
  sync() { for (let i = 0; i < this.children.length; i++) this.children[i].nextElementSibling = this.children[i + 1] || null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'title') this.title = String(v); }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) { const e = ev || {}; e.preventDefault = () => {}; e.stopPropagation = () => {}; for (const f of this.handlers[t] || []) f(e); }
  querySelectorAll() { return []; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
}
const STATS = { '/w/a.js': [12, 3], '/w/b.js': [5, 0], '/w/c.js': [0, 7] };

function build(opts) {
  const o = opts || {};
  const pre = new E('PRE'); const holder = new E('DIV'); holder.appendChild(pre);
  const payload = { version: 2, cwd: '/w', files: o.files || [
    { p: 'a.js', s: 'modified', e: true },
    { p: 'b.js', s: 'written', e: true },
    { p: 'c.js', s: 'deleted', e: false },
  ], more: o.more === undefined ? 3 : o.more };
  const code = new E('CODE'); code.textContent = JSON.stringify(payload); code.parentElement = pre; pre.parentNode = holder;
  global.document = { readyState: 'complete', body: new E('BODY'), createElement: (t) => new E(t), createElementNS: (ns, t) => new E(t), addEventListener: () => {}, querySelectorAll: (sel) => (sel.indexOf('language-changed-files') >= 0 ? [code] : []) };
  global.MutationObserver = class { observe() {} };
  global.setInterval = () => 0;
  const calls = { review: [], open: [], stats: [] };
  global.window = {
    __ccCfCardInstalled: false,
    __ccFileOpen: (p) => { calls.open.push(p); },
    __ccReviewFiles: (paths, title) => {
      calls.review.push({ paths, title });
      return Promise.resolve({ opened: o.opened === undefined ? paths.length : o.opened });
    },
    __ccFileStats: (paths) => {
      calls.stats.push(paths);
      return Promise.resolve(o.noStats ? {} : { stats: STATS });
    },
  };
  eval(fs.readFileSync(require('path').join(__dirname, '..') + '/media/card-renderer.js', 'utf8'));
  const find = (node, pred, out = []) => { if (pred(node)) out.push(node); for (const c of node.children || []) find(c, pred, out); return out; };
  const card = find(holder, (n) => n.dataset && n.dataset.ccCfCard === '1')[0];
  const header = card.children[0];
  const rows = find(card, (n) => n.attrs && /: \/w\//.test(n.attrs.title || ''));
  return { card, header, rows, calls, find };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

(async () => {
  let fails = 0;
  const check = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); if (!cond) fails++; };

  let ctx = build();
  let { card, header, rows, calls, find } = ctx;
  check('one row per file', rows.length === 3, rows.length + '');
  check('header has only the chevron icon', header.children.filter((c) => c.tagName === 'svg').length === 1);
  // The card sits on the chat's own surface. A badge fill (#616161 in Dark
  // Modern) left the deleted count at 1.35:1 and the title at 3.9:1, because
  // every foreground in the rows is an editor-relative theme token.
  check('card paints no fill of its own', !card.style.background, card.style.background);
  check('header title is plain text', /^Changed files \(3\)/.test(header.children[1].textContent), header.children[1].textContent);
  check('no status badges left', !/Modified|Written|Deleted/.test(rows.map((r) => r.textContent).join(' ')),
    rows.map((r) => r.textContent).join(' | '));

  // The leading mark is an icon, not a coloured dot: one SVG per row, and no
  // colour on the row itself — the status is carried by the shape.
  const marks = (row) => row.children.filter((c) => c.tagName === 'span' && c.children.length === 1 && c.children[0].tagName === 'svg');
  check('every row leads with one status icon', rows.every((r) => marks(r).length === 1),
    rows.map((r) => marks(r).length).join(','));
  check('the status icon carries no colour of its own',
    rows.every((r) => !marks(r)[0].style.background && /^var\(--app-secondary-foreground/.test(marks(r)[0].style.color)),
    rows.map((r) => marks(r)[0].style.color).join(' | '));
  check('the three statuses get three different shapes', (() => {
    const d = rows.map((r) => marks(r)[0].children[0].children[0].attrs.d);
    return new Set(d).size === 3;
  })(), rows.map((r) => marks(r)[0].children[0].children[0].attrs.d).join(' | '));

  await tick();
  const rowFor = (file) => rows.find((r) => r.textContent.includes(file));
  check('row counts: +12 -3', rowFor('a.js').textContent.includes('+12-3'), rowFor('a.js').textContent);
  check('counts keep their added/deleted colours', (() => {
    const spans = find(card, (n) => n.tagName === 'span' && /^[+-]\d/.test(n.textContent) && n.style && n.style.color);
    const add = spans.filter((n) => n.textContent[0] === '+');
    const del = spans.filter((n) => n.textContent[0] === '-');
    return add.length > 0 && del.length > 0 &&
      add.every((n) => /addedResourceForeground|diff-addition/.test(n.style.color)) &&
      del.every((n) => /deletedResourceForeground|diff-deletion/.test(n.style.color));
  })(), card.textContent);
  check('row counts: +5 only', rowFor('b.js').textContent.includes('+5') && !rowFor('b.js').textContent.includes('-0'), rowFor('b.js').textContent);
  check('row counts: -7 only', rowFor('c.js').textContent.includes('-7') && !rowFor('c.js').textContent.includes('+0'), rowFor('c.js').textContent);
  check('header totals: +17 -10', header.textContent.includes('+17-10'), header.textContent);
  check('stats requested once for all files', calls.stats.length === 1 && calls.stats[0].length === 3);

  // ---- row click opens the file -------------------------------------------
  rowFor('a.js').dispatch('click');
  check('row click opens the file', calls.open[0] === '/w/a.js' && calls.review.length === 0, JSON.stringify(calls));
  rowFor('c.js').dispatch('click');
  check('deleted row click opens nothing', calls.open.length === 1 && calls.review.length === 0);
  const delName = find(rowFor('c.js'), (n) => n.style && n.style.textDecoration === 'line-through');
  check('deleted name is struck through', delName.length === 1, delName.length + '');

  // ---- per-row Review opens that single diff -------------------------------
  const pill = (row) => find(row, (n) => n.attrs && n.attrs.role === 'button' && n.textContent === 'Review')[0];
  check('each row has a Review button', rows.every((r) => !!pill(r)));
  pill(rowFor('a.js')).dispatch('click');
  check('row Review requests one file', calls.review.length === 1 && calls.review[0].paths[0] === '/w/a.js',
    JSON.stringify(calls.review));
  check('row Review does not open the file', calls.open.length === 1);
  pill(rowFor('c.js')).dispatch('click');
  check('deleted row Review requests its diff', calls.review.length === 2 && calls.review[1].paths[0] === '/w/c.js');

  // ---- empty diff falls back to opening the file --------------------------
  ctx = build({ opened: 0 });
  const rows2 = ctx.rows; const calls2 = ctx.calls;
  const pill2 = (row) => ctx.find(row, (n) => n.attrs && n.attrs.role === 'button' && n.textContent === 'Review')[0];
  pill2(rows2.find((r) => r.textContent.includes('a.js'))).dispatch('click');
  await tick();
  check('empty diff falls back to open_file', calls2.open[0] === '/w/a.js', JSON.stringify(calls2.open));
  calls2.open.length = 0;
  pill2(rows2.find((r) => r.textContent.includes('c.js'))).dispatch('click');
  await tick();
  check('empty diff on a deleted file opens nothing', calls2.open.length === 0, JSON.stringify(calls2.open));

  // ---- header Review still covers every file ------------------------------
  ctx = build();
  const headReview = ctx.find(ctx.header, (n) => n.attrs && n.attrs.role === 'button').find((n) => /^Review \d+/.test(n.textContent));
  check('header Review button present', !!headReview, headReview && headReview.textContent);
  headReview.dispatch('click');
  check('header Review sends all three paths', ctx.calls.review.length === 1 && ctx.calls.review[0].paths.length === 3,
    JSON.stringify(ctx.calls.review[0] && ctx.calls.review[0].paths));

  // ---- the hook's own counts win, git only fills the gaps ------------------
  ctx = build({
    noStats: true,
    more: 2,
    files: [
      { p: 'a.js', s: 'modified', e: true, add: 4, del: 2 },
      { p: 'b.js', s: 'written', e: true },
    ],
  });
  const rowsTurn = ctx.rows;
  const rowA = rowsTurn.find((r) => r.textContent.includes('a.js'));
  const rowB = rowsTurn.find((r) => r.textContent.includes('b.js'));
  check('a committed file still shows what this turn changed',
    rowA.textContent.includes('+4-2'), rowA.textContent);
  check('the header totals the turn counts immediately',
    ctx.header.textContent.includes('+4-2'), ctx.header.textContent);
  check('git is asked only for the file the hook could not count',
    ctx.calls.stats.length === 1 && ctx.calls.stats[0].length === 1 &&
    ctx.calls.stats[0][0].endsWith('/b.js'),
    JSON.stringify(ctx.calls.stats));
  await tick();
  check('the uncounted file keeps its blank counts', !/\+\d|-\d/.test(rowB.textContent.replace('b.js', '')),
    rowB.textContent);
  check('the header is not double-counted',
    ctx.header.textContent.includes('+4-2') && !ctx.header.textContent.includes('+9'),
    ctx.header.textContent);

  // ---- no stats bridge: card still renders ---------------------------------
  ctx = build({ noStats: true });
  await tick();
  check('cards render without counts when stats are unavailable', /Changed files \(3\)/.test(ctx.header.textContent), ctx.header.textContent);

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
