// Separate panel backgrounds: every page is tagged with which Claude panel
// it hosts (keyed on the host's own IS_SESSION_LIST_ONLY flag, the one marker
// the chat page cannot fake), and the --app-primary-background remap is
// scoped to the session-list page and to that one custom property alone.
const fs = require('fs');
const vm = require('vm');

const PAYLOAD = require('path').join(__dirname) + '/.artifacts/session-tweaks.js';
const code = fs.readFileSync(PAYLOAD, 'utf8');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// ---- minimal DOM -----------------------------------------------------------
// Bare page: a head, a body, nothing else. Only what start() touches.
class Elem {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this._text = '';
  }
  appendChild(c) { this.children.push(c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
}

// `listOnly` is the host's IS_SESSION_LIST_ONLY; `opts` lands in the prelude
// global. Returns the body and the injected style text.
function run(listOnly, opts) {
  const head = new Elem('head');
  const body = new Elem('body');
  const document = {
    head,
    body,
    documentElement: new Elem('html'),
    createElement: (t) => new Elem(t),
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const sandbox = {
    window: { IS_SESSION_LIST_ONLY: listOnly, __ccStweaksOpts: opts },
    document,
    HTMLElement: class {},
    MutationObserver: function () { this.observe = () => {}; },
    setInterval: () => 0,
    setTimeout: () => 0,
    requestAnimationFrame: () => 0,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const style = head.children.find((c) => c.attrs['data-stw'] === '');
  return { body, css: style ? style.textContent : '' };
}

const RULE = 'body[data-stw-kind="sessions"]{--app-primary-background:' +
  'var(--vscode-panel-background,var(--vscode-sideBar-background));}';

// ---- session-list page, defaults -------------------------------------------
{
  const { body, css } = run(true, {
    searchButton: false, modeSwitcher: false, inactiveIndicator: false,
    defaultMode: 'timeline',
  });
  check('session-list page is tagged sessions', body.attrs['data-stw-kind'] === 'sessions');
  check('the remap rule is injected', css.indexOf(RULE) !== -1);
  const m = /body\[data-stw-kind="sessions"\]\{([^}]*)\}/.exec(css);
  const decls = m ? m[1].split(';').filter((s) => s.trim()) : [];
  check('the rule remaps exactly one property', decls.length === 1);
  check('the one property is the app background, not a vscode token',
    decls.length === 1 && /^--app-primary-background:/.test(decls[0].trim()));
}

// ---- chat page --------------------------------------------------------------
{
  const { body, css } = run(false, {
    searchButton: false, modeSwitcher: false, inactiveIndicator: false,
    defaultMode: 'timeline',
  });
  check('chat page is tagged chat', body.attrs['data-stw-kind'] === 'chat');
  check('the rule is page-scoped and cannot match the chat tag',
    css.indexOf(RULE) !== -1 && css.indexOf('data-stw-kind="chat"') === -1);
}

// ---- the setting turns the remap off, the tag stays -------------------------
{
  const off = {
    searchButton: false, modeSwitcher: false, inactiveIndicator: false,
    separatePanelBackgrounds: false, defaultMode: 'timeline',
  };
  const sessions = run(true, off);
  const chat = run(false, off);
  check('sessions page keeps its tag with the setting off',
    sessions.body.attrs['data-stw-kind'] === 'sessions');
  check('chat page keeps its tag with the setting off',
    chat.body.attrs['data-stw-kind'] === 'chat');
  check('the remap rule is absent with the setting off',
    sessions.css.indexOf('--app-primary-background:') === -1 &&
      chat.css.indexOf('--app-primary-background:') === -1);
}

// ---- no baked options at all: default is on ---------------------------------
{
  const { body, css } = run(true, undefined);
  check('missing prelude still tags the page', body.attrs['data-stw-kind'] === 'sessions');
  check('missing prelude defaults the remap on', css.indexOf(RULE) !== -1);
}

console.log(fails === 0 ? 'background suite passed' : fails + ' failure(s)');
process.exit(fails === 0 ? 0 : 1);
