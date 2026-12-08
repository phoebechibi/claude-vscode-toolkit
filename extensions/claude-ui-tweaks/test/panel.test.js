// The pinned Account & usage bar and the hidden Session manager header.
// Evaluates the real payload IIFE against a hand-rolled DOM: the panel is
// engaged only when both section labels are found under a `root_` parent,
// the usage body is tagged for the overlay, and a collapsed session list is
// re-expanded through the header's own toggle.
const fs = require('fs');
const vm = require('vm');

const PAYLOAD = require('path').join(__dirname) + '/.artifacts/session-tweaks.js';
const code = fs.readFileSync(PAYLOAD, 'utf8');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// ---- minimal DOM -----------------------------------------------------------
// Only what the payload touches with every sub-feature off: body attributes,
// the section chrome of the panel, the style element, and click() counters.
// The payload narrows with `instanceof HTMLElement`, so the stub elements are
// derived from the very class handed to the sandbox.
class DomNode {}
class Elem extends DomNode {
  constructor(tag, cls) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.handlers = {};
    this._text = '';
    this.className = cls || '';
    this.offsetHeight = 0;
    this.clicked = 0;
    const self = this;
    this.style = {
      _props: {},
      setProperty(k, v) { this._props[k] = v; },
      getPropertyValue(k) { return this._props[k] ?? ''; },
    };
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(t, f) { (this.handlers[t] = this.handlers[t] || []).push(f); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get parentElement() { return this.parentNode; }
  click() { this.clicked += 1; }
  matches(sel) {
    // The payload's selectors are single `[class*="prefix_"]` attribute tests
    // at every site this suite reaches.
    const m = /^\[class\*="([^"]+)"\]$/.exec(sel);
    if (m) return typeof this.className === 'string' && this.className.indexOf(m[1]) !== -1;
    return false;
  }
  querySelector(sel) {
    for (const c of this.children) {
      if (c.matches(sel)) return c;
      const hit = c.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    for (const c of this.children) {
      if (c.matches(sel)) out.push(c);
      out.push(...c.querySelectorAll(sel));
    }
    return out;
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

// The panel as the host renders it: root > [usage header, (usage body),
// session-manager header, sessions body]. `collapsed` adds the host's
// sessionsBodyCollapsed class to the body.
function panelDoc(collapsed) {
  const root = new Elem('div', 'root_djirOA');
  const usageHeader = new Elem('div', 'sectionHeader_djirOA');
  usageHeader.offsetHeight = 26;
  const usageToggle = new Elem('button', 'sectionToggle_djirOA');
  const usageLabel = new Elem('span', 'sectionLabel_djirOA');
  usageLabel._text = 'Account & usage';
  usageToggle.appendChild(usageLabel);
  usageHeader.appendChild(usageToggle);
  const usageBody = new Elem('div', 'container_x accountUsageBody_djirOA');
  const smHeader = new Elem('div', 'sectionHeader_djirOA');
  const smToggle = new Elem('button', 'sectionToggle_djirOA');
  const smLabel = new Elem('span', 'sectionLabel_djirOA');
  smLabel._text = 'Session manager';
  smToggle.appendChild(smLabel);
  smHeader.appendChild(smToggle);
  const body = new Elem('div', collapsed
    ? 'sessionsBody_djirOA sessionsBodyCollapsed_djirOA'
    : 'sessionsBody_djirOA');
  root.appendChild(usageHeader);
  root.appendChild(usageBody);
  root.appendChild(smHeader);
  root.appendChild(body);
  return { root, usageHeader, usageToggle, usageBody, smHeader, smToggle, body };
}

// Runs the payload once with every sub-feature off, so the strip and the
// row annotations are inert and only the panel logic is under test.
function run(doc, look) {
  const head = new Elem('head');
  const bodyEl = new Elem('body');
  if (look === 'new') bodyEl.setAttribute('data-look', 'new');
  bodyEl.appendChild(doc.root);
  const document = {
    head,
    body: bodyEl,
    documentElement: new Elem('html'),
    createElement: (t) => new Elem(t),
    addEventListener: () => {},
    querySelector: (sel) => {
      if (sel === 'body') return bodyEl;
      return head.querySelector(sel) || bodyEl.querySelector(sel);
    },
    querySelectorAll: (sel) => [
      ...head.querySelectorAll(sel),
      ...bodyEl.querySelectorAll(sel),
    ],
  };
  const window = {
    IS_SESSION_LIST_ONLY: true,
    __ccStweaksOpts: { searchButton: false, modeSwitcher: false, inactiveIndicator: false, defaultMode: 'timeline' },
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
  return { document, bodyEl, head };
}

// ---- the new look is left alone --------------------------------------------
// The new look (body[data-look="new"]) has no header row, no section labels,
// no "Session manager" header, and an Account footer the host pins itself.
// The old look's annotations must not run there.
{
  const doc = panelDoc(false);
  const { bodyEl } = run(doc, 'new');
  check('new look: panel root is not tagged', !doc.root.attrs['data-stw-panel']);
  check('new look: usage header is not reordered', !doc.usageHeader.attrs['data-stw-usage-bar']);
  check('new look: no header is marked for hiding', !doc.smHeader.attrs['data-stw-sm-header']);
  check('new look: the body is still found', doc.body === bodyEl.querySelector('[class*="sessionsBody_"]'));
}

// ---- engaged panel ---------------------------------------------------------
{
  const doc = panelDoc(false);
  const { head } = run(doc);

  check('root is tagged as the panel', doc.root.attrs['data-stw-panel'] === '');
  check('usage header is tagged as the bar', doc.usageHeader.attrs['data-stw-usage-bar'] === '');
  check('session-manager header is tagged for hiding', doc.smHeader.attrs['data-stw-sm-header'] === '');
  check('usage body is tagged for the overlay', doc.usageBody.attrs['data-stw-usage-body'] === '');
  check('bar height is measured onto the root',
    doc.root.style.getPropertyValue('--stw-usage-bar') === '26px');

  const css = head.children.map((c) => c.textContent).join('');
  check('styles were injected', css.length > 0);
  check('bar pins to the floor with sticky', css.indexOf('position:sticky') !== -1 && css.indexOf('[data-stw-usage-bar]') !== -1);
  check('overlay floats above the bar, viewport-fixed so it never scrolls with the list', css.indexOf('[data-stw-usage-body]') !== -1 && css.indexOf('position:fixed') !== -1);
  check('overlay is opaque', css.indexOf('background:' + 'var(--app-primary-background,var(--vscode-sideBar-background,#252526)) !important') !== -1);
  check('overlay sits flush on the bar', css.indexOf('bottom:var(--stw-usage-bar,27px);') !== -1 && css.indexOf('border-radius:8px 8px 0 0') !== -1);
  check('bar yields its seam to the open overlay', css.indexOf(':has(+ [data-stw-usage-body])') !== -1 && css.indexOf('border-top-color:transparent') !== -1);
  check('overlay anchors to the measured bar height', css.indexOf('var(--stw-usage-bar,27px)') !== -1);
  check('session-manager header is hidden', css.indexOf('[data-stw-sm-header]{display:none !important;}') !== -1);
  check('chevron flips for a bottom-anchored disclosure', css.indexOf('rotate(-90deg)') !== -1 && css.indexOf('rotate(90deg)') !== -1);
  check('collapsed list is left alone when expanded', doc.smToggle.clicked === 0);
}

// ---- collapsed list is re-expanded -----------------------------------------
{
  const doc = panelDoc(true);
  run(doc);
  check('collapsed list is re-opened via the host toggle', doc.smToggle.clicked === 1);
}

// ---- degraded panel --------------------------------------------------------
{
  const doc = panelDoc(false);
  // Before auth resolves, the host renders no usage section at all — the
  // header hiding must still engage, and only the bar stays missing.
  doc.root.children[0].querySelector('[class*="sectionLabel_"]')._text = 'Usage';
  const { head } = run(doc);
  check('a missing usage section still tags the panel', doc.root.attrs['data-stw-panel'] === '');
  check('a missing usage section still hides the header', doc.smHeader.attrs['data-stw-sm-header'] === '');
  check('a missing usage section leaves the bar unengaged', doc.usageHeader.attrs['data-stw-usage-bar'] === undefined);

  // And the payload must still have injected its styles without the bar.
  const css = head.children.map((c) => c.textContent).join('');
  check('styles still injected on a degraded panel', css.length > 0);
}

{
  const doc = panelDoc(false);
  // A host that renames the session-manager caption keeps the bar working.
  doc.root.children[2].querySelector('[class*="sectionLabel_"]')._text = 'Sessions';
  run(doc);
  check('a renamed session-manager label keeps the bar pinned', doc.usageHeader.attrs['data-stw-usage-bar'] === '');
  check('a renamed session-manager label keeps the header visible', doc.smHeader.attrs['data-stw-sm-header'] === undefined);
  check('the panel root is still tagged', doc.root.attrs['data-stw-panel'] === '');
}

// ---- collapsed list re-opens even before the usage section renders ---------
{
  const doc = panelDoc(true);
  doc.root.children[0].querySelector('[class*="sectionLabel_"]')._text = 'Usage';
  run(doc);
  check('collapsed list re-opens without the usage section', doc.smToggle.clicked === 1);
}

// ---- sessions body not a direct child of a root_ element --------------------
{
  const doc = panelDoc(false);
  doc.root.className = 'someOtherRoot_x';
  run(doc);
  check('a non-root parent is not engaged', doc.root.attrs['data-stw-panel'] === undefined);
}

console.log(fails === 0 ? 'panel suite passed' : fails + ' failure(s)');
process.exit(fails === 0 ? 0 : 1);
