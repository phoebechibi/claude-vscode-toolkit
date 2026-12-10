const fs = require('fs');
const vm = require('vm');

const RENDERER = require('path').join(__dirname, '..') + '/media/card-renderer.js';
const code = fs.readFileSync(RENDERER, 'utf8');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

class Elem {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.attrs = {};
    this.dataset = {};
    this.handlers = {};
    this._text = '';
    this._classes = cls ? cls.split(/\s+/) : [];
    this.top = 0;
    this.h = 100;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
  }
  get firstChild() { return this.children[0] || null; }
  get classList() { const l = this._classes; return { contains: (c) => l.indexOf(c) >= 0 }; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  dispatch(t, ev) {
    const e = ev || {};
    e.preventDefault = () => {};
    e.stopPropagation = () => {};
    for (const f of (this.handlers[t] || []).slice()) f(e);
  }
  getBoundingClientRect() { const top = this.top - ((this.parentNode && this.parentNode.scrollTop) || 0);
    return { top: top, height: this.h, right: 780, left: 100, width: 680 }; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
}

function matches(node, sel) {
  if (!node || node.tagName === undefined) return false;
  if (sel.indexOf('[') === 0) {
    const body = sel.slice(1, -1);
    const star = body.indexOf('*=');
    if (star >= 0) {
      const v = body.slice(star + 2).replace(/^"|"$/g, '');
      return node._classes.some((c) => c.indexOf(v) === 0);
    }
    const eq = body.indexOf('=');
    if (eq < 0) return body in node.attrs || body in node.dataset;
    return node.attrs[body.slice(0, eq)] === body.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return false;
}
function walk(root, pred, out = []) { if (pred(root)) out.push(root); for (const c of root.children) walk(c, pred, out); return out; }

function scenario(nUsers, width, look) {
  const body = new Elem('body');
  if (look) body.setAttribute('data-look', look);
  const box = new Elem('div', 'messagesContainer_abc');
  box.top = 50; box.h = 600; box.scrollHeight = 2000; box.clientHeight = 600;
  if (width) box.getBoundingClientRect = () => ({ top: 50, height: 600, right: 780, left: 100, width: width });
  body.appendChild(box);
  const rows = [];
  for (let i = 0; i < nUsers; i++) {
    const u = new Elem('div', 'message');
    u.setAttribute('data-transcript-message', '');
    u.top = 100 + i * 200;
    u.textContent = 'prompt number ' + i;
    box.appendChild(u);
    rows.push(u);
    const a = new Elem('div', 'message');
    a.setAttribute('data-transcript-message', '');
    a.setAttribute('data-testid', 'assistant-message');
    a.top = 160 + i * 200;
    a.textContent = 'answer number ' + i;
    box.appendChild(a);
  }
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
  const timers = { intervals: [], timeouts: [] };
  const window = { __ccCfCardInstalled: false, innerWidth: 800, innerHeight: 900, addEventListener: () => {} };
  const sandbox = {
    window, document, console,
    setTimeout: (f) => timers.timeouts.push(f),
    setInterval: (f) => { timers.intervals.push(f); return timers.intervals.length; },
    MutationObserver: class { observe() {} },
    Date, JSON, Math, Object, Array, String, Number, RegExp, Promise, parseInt, isNaN,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { body, box, rows, document, timers, window };
}

const rail = (ctx) => walk(ctx.body, (n) => n.attrs && n.attrs['data-ccf-rail'] === '1')[0];
const bar = (item) => item.children[0];
const scale = (item) => {
  const m = /scaleX\(([\d.]+)\)/.exec(bar(item).style.transform || '');
  return m ? Number(m[1]) : NaN;
};

(() => {
  // ---- rail appears with one tick per prompt ------------------------------
  let ctx = scenario(3);
  ctx.timers.intervals[0]();
  let r = rail(ctx);
  check('rail is created for a multi-turn session', !!r);
  check('one tick per prompt, none for answers', r && r.children.length === 3,
    r && String(r.children.length));
  check('ticks carry the prompt text', r && r.children[1].attrs['aria-label'] === 'prompt number 1',
    r && r.children[1].attrs['aria-label']);
  check('rail is pinned to the panel, not the page flow',
    r && r.style.position === 'fixed' && r.style.top === '325px' && r.style.left === '104px' &&
    r.style.right === 'auto',
    r && JSON.stringify({ pos: r.style.position, top: r.style.top, left: r.style.left, right: r.style.right }));
  check('the rail is a fixed lane of stacked items',
    r && r.style.width === '30px' && r.style.height === '51px',
    r && JSON.stringify({ w: r.style.width, h: r.style.height }));
  check('first turn is lit by default',
    r && bar(r.children[0]).style.opacity === '1' && r.children[0].attrs['data-ccf-active'] === '1');
  check('the lit dash is the long one',
    r && scale(r.children[0]) === 2 && bar(r.children[0]).style.height === '2px' &&
    scale(r.children[1]) === 1 && bar(r.children[1]).style.height === '1px',
    r && r.children.map((c) => scale(c)).join(','));
  check('other turns are dim', r && bar(r.children[2]).style.opacity === '.65' &&
    r.children[2].attrs['data-ccf-active'] === '0');

  // ---- the wave: hovering raises a stair-step around the pointer ----------
  r.top = 325; r.h = 51; r.clientHeight = 51;
  r.dispatch('mousemove', { clientY: 350 }); // index 1 of 0..2
  check('pointer raises its own bar the most', scale(rail(ctx).children[1]) === 3,
    rail(ctx).children.map((c) => scale(c)).join(','));
  check('the wave tapers one step at a time',
    scale(rail(ctx).children[0]) === 2 && scale(rail(ctx).children[2]) === 2,
    rail(ctx).children.map((c) => scale(c)).join(','));
  check('the bar under the pointer is highlighted',
    bar(rail(ctx).children[1]).style.opacity === '1' &&
    /app-primary-foreground/.test(bar(rail(ctx).children[1]).style.background),
    bar(rail(ctx).children[1]).style.background);
  check('only the bar under the pointer pulses',
    rail(ctx).children[1].attrs['data-ccf-near'] === '1' &&
    rail(ctx).children[0].attrs['data-ccf-near'] === '0',
    rail(ctx).children.map((c) => c.attrs['data-ccf-near']).join(','));
  r.dispatch('mouseleave');
  check('the wave collapses when the pointer leaves',
    scale(rail(ctx).children[1]) === 1 && scale(rail(ctx).children[2]) === 1,
    rail(ctx).children.map((c) => scale(c)).join(','));

  // ---- mode follows the width the transcript actually gets ----------------
  let narrow = scenario(3, 340);
  narrow.timers.intervals[0]();
  let nr = rail(narrow);
  check('a narrow panel uses the compact lane',
    nr.style.width === '24px' && bar(nr.children[1]).style.width === '6px',
    JSON.stringify({ lane: nr.style.width, bar: bar(nr.children[1]).style.width }));
  check('compact wave peak stays inside the lane', scale(nr.children[1]) === 1);
  let edge = scenario(3, 280);
  edge.timers.intervals[0]();
  check('a squeezed panel uses the edge lane', rail(edge).style.width === '18px',
    rail(edge) && rail(edge).style.width);

  // ---- hover shows the prompt brief ---------------------------------------
  const styleText = ctx.document.head.children.map((c) => c._text).join('');
  check('the lane scrolls without a scrollbar',
    /scrollbar-width:none/.test(styleText) && /overflow-y:auto/.test(styleText));
  check('bars grow from the panel edge', /transform-origin:left center/.test(styleText) &&
    /data-ccf-rail\]\{[^}]*align-items:flex-start/.test(styleText),
    styleText.match(/\[data-ccf-rail\]\{[^}]*\}/)[0]);
  check('the brief is clamped to three lines', /-webkit-line-clamp:3/.test(styleText));
  check('the bar under the pointer pulses', /ccf-rail-pulse/.test(styleText));
  r.children[1].dispatch('mouseenter');
  const tip = walk(ctx.body, (n) => n.attrs && n.attrs['data-ccf-tip'] === '1')[0];
  check('hovering a dash names the turn', tip && tip.style.display === 'block' &&
    tip.children[0].textContent === 'Turn 2 of 3', tip && JSON.stringify({
      d: tip.style.display, t: tip.children[0] && tip.children[0].textContent }));
  check('the brief has a bold title line', tip && tip.children[1].textContent === 'prompt number 1' &&
    tip.children[1].className === 'ccf-tip-title', tip && tip.children[1].textContent);
  check('a one-line prompt has no body', tip && tip.children.length === 2);
  check('the brief sits right of its dash', tip && tip.style.left === '788px' && tip.style.right === 'auto',
    tip && JSON.stringify({ top: tip.style.top, left: tip.style.left, right: tip.style.right }));
  r.children[1].dispatch('mouseleave');
  check('leaving hides the brief', tip && tip.style.display === 'none');

  // ---- clicking jumps to that turn ----------------------------------------
  r.children[2].dispatch('click');
  check('click scrolls that prompt to the top', ctx.box.scrollTop === 442, String(ctx.box.scrollTop));
  check('the clicked turn becomes the lit one', rail(ctx).children[2].attrs['data-ccf-active'] === '1' &&
    rail(ctx).children[0].attrs['data-ccf-active'] === '0');

  // ---- a multi-line prompt is split title / body --------------------------
  const two = new Elem('div', 'message');
  two.setAttribute('data-transcript-message', '');
  two.top = 900;
  two.textContent = '好，开始吧\n开始。先把最后几个实现细节确认清楚：调用链上的返回结构、usage DB 的查询能力，以及现有测试框架。';
  ctx.box.appendChild(two);
  ctx.timers.intervals[0]();
  const ticks2 = rail(ctx).children;
  ticks2[ticks2.length - 1].dispatch('mouseenter');
  const tip2 = walk(ctx.body, (n) => n.attrs && n.attrs['data-ccf-tip'] === '1')[0];
  check('title is the prompt first line', tip2.children[1].textContent === '好，开始吧', tip2.children[1].textContent);
  check('body keeps the rest', /^开始。先把最后几个实现细节确认清楚/.test(tip2.children[2].textContent),
    tip2.children[2] && tip2.children[2].textContent.slice(0, 30));
  check('the brief counts the turns', tip2.children[0].textContent === 'Turn 4 of 4',
    tip2.children[0].textContent);
  ticks2[ticks2.length - 1].dispatch('mouseleave');

  // ---- scrolling updates the lit tick --------------------------------------
  ctx.box.scrollTop = 250;
  ctx.box.dispatch('scroll');
  check('scroll lights the turn under the top edge',
    rail(ctx).children[1].attrs['data-ccf-active'] === '1' &&
    rail(ctx).children[0].attrs['data-ccf-active'] === '0',
    rail(ctx).children.map((c) => c.attrs['data-ccf-active']).join(','));
  ctx.box.scrollTop = 0;
  ctx.box.dispatch('scroll');
  check('scrolling back lights the first turn again',
    rail(ctx).children[0].attrs['data-ccf-active'] === '1');

  // ---- ticks follow the transcript ----------------------------------------
  const extra = new Elem('div', 'message');
  extra.setAttribute('data-transcript-message', '');
  extra.top = 700;
  extra.textContent = 'prompt number 3';
  ctx.box.appendChild(extra);
  ctx.timers.intervals[0]();
  check('a new prompt adds a tick', rail(ctx).children.length === 5, String(rail(ctx).children.length));

  // ---- a long session scrolls inside a capped lane ------------------------
  let long = scenario(60);
  long.timers.intervals[0]();
  const big = rail(long);
  check('a long rail is capped at 64% of the panel', big.style.height === '384px', big.style.height);
  check('every turn keeps its own bar', big.children.length === 60, String(big.children.length));
  big.clientHeight = 384;
  long.box.scrollTop = 100 + 40 * 200 - 62;
  long.box.dispatch('scroll');
  check('the lane centres the current turn when it falls outside',
    big.scrollTop === 340 && big.children[40].attrs['data-ccf-active'] === '1',
    JSON.stringify({ scrollTop: big.scrollTop, active: big.children.findIndex((c) => c.attrs['data-ccf-active'] === '1') }));

  // ---- keyboard: j/k walk, Home/End and ⌘+arrow jump -----------------------
  let kb = scenario(4);
  kb.timers.intervals[0]();
  let kr = rail(kb);
  check('only the current bar is a tab stop',
    kr.children[0].tabIndex === 0 && kr.children[1].tabIndex === -1 &&
    kr.children[3].tabIndex === -1,
    kr.children.map((c) => c.tabIndex).join(','));
  kb.box.scrollTop = 0;
  kb.box.dispatch('scroll');
  kr.dispatch('keydown', { key: 'j' });
  check('j moves to the next turn',
    rail(kb).children[1].attrs['data-ccf-active'] === '1' && kb.box.scrollTop > 0,
    JSON.stringify({ active: rail(kb).children.findIndex((c) => c.attrs['data-ccf-active'] === '1'), top: kb.box.scrollTop }));
  check('the tab stop follows the current turn', rail(kb).children[1].tabIndex === 0 &&
    rail(kb).children[0].tabIndex === -1);
  rail(kb).dispatch('keydown', { key: 'k' });
  check('k moves back', rail(kb).children[0].attrs['data-ccf-active'] === '1');
  rail(kb).dispatch('keydown', { key: 'End' });
  check('End jumps to the last turn', rail(kb).children[3].attrs['data-ccf-active'] === '1');
  rail(kb).dispatch('keydown', { key: 'Home' });
  check('Home jumps to the first turn', rail(kb).children[0].attrs['data-ccf-active'] === '1');
  rail(kb).dispatch('keydown', { key: 'ArrowDown', metaKey: true });
  check('cmd+arrow jumps to the last turn', rail(kb).children[3].attrs['data-ccf-active'] === '1');
  rail(kb).dispatch('keydown', { key: 'ArrowUp', metaKey: true });
  check('cmd+up jumps to the first turn', rail(kb).children[0].attrs['data-ccf-active'] === '1');
  let prevented = false;
  rail(kb).dispatch('keydown', { key: 'x', preventDefault: () => { prevented = true; } });
  check('unhandled keys are left alone', prevented === false);

  // ---- visited turns fade so unvisited ones read first ---------------------
  const before = rail(kb).children.map((c) => c.children[0].style.opacity);
  check('turns reached by j/k are marked read',
    rail(kb).children[1].children[0].style.opacity === '.38' &&
    rail(kb).children[2].children[0].style.opacity === '.65',
    before.join(',') + ' -> ' + rail(kb).children.map((c) => c.children[0].style.opacity).join(','));

  // ---- the recovered half is separated by a compaction divider -------------
  let sp = scenario(4);
  sp.window.__ccHistState = 'injected';
  sp.window.__ccHistCut = 3;
  sp.timers.intervals[0]();
  let sr = rail(sp);
  check('a divider marks where recovered turns end',
    sr.children.length === 5 && sr.children[3].attrs['data-ccf-sep'] === '1',
    sr.children.map((c) => (c.attrs['data-ccf-sep'] ? 'SEP' : 'bar')).join(','));
  check('the divider carries a label', sr.children[3].title === 'Compaction boundary');
  check('the lane makes room for the divider', sr.style.height === '71px', sr.style.height);
  sr.top = 0; sr.h = 71; sr.clientHeight = 71;
  // item 4 sits below the divider: 6 + 4*13 + 7 = 65, centre 71.
  sr.dispatch('mousemove', { clientY: 71 });
  check('the pointer still lands on the right bar below the divider',
    sr.children[4].attrs['data-ccf-near'] === '1',
    sr.children.map((c) => c.attrs['data-ccf-near']).join(','));
  sr.dispatch('mousemove', { clientY: 32 }); // item 2: 6 + 2*13 + 6
  check('bars above the divider are unaffected',
    sr.children[2].attrs['data-ccf-near'] === '1',
    sr.children.map((c) => c.attrs['data-ccf-near']).join(','));
  check('bars still map one-to-one to turns',
    sr.children.filter((c) => c.attrs['data-ccf-tick'] === undefined && c.attrs['data-ccf-sep'] !== '1').length === 4,
    String(sr.children.length));

  // ---- turns still on disk are shown as a gap ------------------------------
  sp = scenario(4);
  sp.window.__ccHistState = 'injected';
  sp.window.__ccHistMore = true;
  sp.timers.intervals[0]();
  sr = rail(sp);
  check('unloaded turns appear as a dashed gap above the first one',
    sr.children[0].attrs['data-ccf-ghost'] === '1' && sr.children[1].attrs['data-ccf-item'] === '1',
    sr.children.map((c) => (c.attrs['data-ccf-ghost'] ? 'GAP' : c.attrs['data-ccf-item'] ? 'turn' : '?')).join(','));
  check('the gap says what it is for', /not loaded/.test(sr.children[0].title), sr.children[0].title);
  sp.window.__ccHistMore = false;
  sp.timers.intervals[0]();
  sr = rail(sp);
  check('the gap goes away once everything is loaded',
    !sr.children.some((c) => c.attrs['data-ccf-ghost'] === '1'));

  // ---- nothing to navigate -------------------------------------------------
  ctx = scenario(1);
  ctx.timers.intervals[0]();
  check('a single-prompt session gets no rail', !rail(ctx));

  ctx = scenario(3);
  ctx.timers.intervals[0]();
  check('rail exists before the container goes away', !!rail(ctx));
  ctx.body.removeChild(ctx.box);
  ctx.timers.intervals[0]();
  check('rail is removed with the transcript', !rail(ctx));

  // ---- the new look moves the lane to the right gutter ---------------------
  // Its rows start at the dot column and the prompt blocks run the full width
  // of the transcript, so a lane on the left painted over the prompts. On the
  // right the bars grow inward (origin flips to the right edge) and the brief
  // opens to the left of the lane instead of over the transcript.
  let nl = scenario(3, undefined, 'new');
  nl.timers.intervals[0]();
  const nr2 = rail(nl);
  check('the new look puts the rail on the right',
    nr2.attrs['data-side'] === 'right' && nr2.style.left === 'auto'
      && nr2.style.right === '24px' && nr2.style.width === '30px',
    JSON.stringify({ side: nr2.attrs['data-side'], left: nr2.style.left, right: nr2.style.right }));
  const nstyle = nl.document.head.children.map((c) => c._text).join('');
  check('right-side bars grow from the right edge',
    nstyle.includes("[data-ccf-rail][data-side='right']{align-items:flex-end}")
      && nstyle.includes("[data-ccf-rail][data-side='right'] [data-ccf-tick]{transform-origin:right center}"),
    'stylesheet');
  nr2.children[1].dispatch('mouseenter');
  const ntip = walk(nl.body, (n) => n.attrs && n.attrs['data-ccf-tip'] === '1')[0];
  check('the brief opens away from the right lane',
    ntip && ntip.style.left === 'auto' && ntip.style.right === '708px',
    ntip && JSON.stringify({ left: ntip.style.left, right: ntip.style.right }));
  // The old look keeps the left gutter exactly as before.
  ctx = scenario(3);
  ctx.timers.intervals[0]();
  const ol = rail(ctx);
  check('the old look keeps the rail on the left',
    ol.attrs['data-side'] === 'left' && ol.style.left === '104px' && ol.style.right === 'auto',
    JSON.stringify({ side: ol.attrs['data-side'], left: ol.style.left }));

  // ---- the wave answers the item the pointer entered -----------------------
  // The lane's own mousemove feeds the wave, but a move that never crosses
  // the rail itself (the rail mounted under the pointer) delivers none; the
  // item's mouseenter is the signal that always arrives.
  let en = scenario(3);
  en.timers.intervals[0]();
  const enRail = rail(en);
  enRail.children[1].dispatch('mouseenter');
  check('entering a dash alone raises the step around it',
    scale(enRail.children[1]) === 3 && scale(enRail.children[0]) === 2,
    enRail.children.map((c) => scale(c)).join(','));

  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
