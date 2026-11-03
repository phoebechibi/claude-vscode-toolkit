// The host snippet for New session reuse: splicing it into a stand-in for the
// official extension.js (insert, replace, strip) and running the injected code
// against a fake panel registry.
const vm = require('vm');
const {
  HOST_OPEN,
  HOST_CLOSE,
  HOST_GEN,
  HOST_ANCHOR,
  hostSnippet,
  stripHost,
  patchHostText,
} = require('./.artifacts/host.js');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// Shaped like the real method: one `async createPanel(`, plain parameters, and
// another extension's marker elsewhere in the file.
const HOST = [
  'var foreign="/*cc-cf-host-case*/";',
  'class Manager{',
  'async createPanel(e,t,n,r,o,i,s,a=!1){if(e=this.resolveTeleportedCopy(e),e){return{startedInNewColumn:!1}}return{startedInNewColumn:!0}}',
  'other(){return 1}}',
].join('\n');

// ---- splicing --------------------------------------------------------------
{
  const r = patchHostText(HOST);
  check('a host with one anchor is patched', r.status === 'patched', r.status);
  check('the snippet lands right after the body brace',
    r.text.includes('a=!1){' + hostSnippet()));
  check('the patched host still parses',
    (() => { try { new vm.Script(r.text); return true; } catch { return false; } })());
  check('the foreign marker is left alone', r.text.includes('/*cc-cf-host-case*/'));
  check('the anchor is still there', r.text.split(HOST_ANCHOR).length - 1 === 1);
}

{
  const once = patchHostText(HOST).text;
  const twice = patchHostText(once);
  check('patching an already patched host is a no-op',
    twice.status === 'current' && twice.text === once, twice.status);
  check('exactly one block exists', once.split(HOST_OPEN).length === 2 &&
    once.split(HOST_CLOSE).length === 2);
}

{
  check('strip returns the original file', stripHost(patchHostText(HOST).text) === HOST);
}

{
  const stale = patchHostText(HOST).text
    .split(HOST_GEN).join('/*cc-stw-host-v0*/');
  const r = patchHostText(stale);
  check('an older generation is replaced, not stacked',
    r.status === 'patched' && !r.text.includes('cc-stw-host-v0') &&
      r.text.split(HOST_OPEN).length === 2, r.status);
}

// ---- degrading when the host moves ----------------------------------------
{
  const missing = patchHostText('var x=1;');
  check('no anchor leaves the file untouched',
    missing.status === 'anchor-missing' && missing.text === 'var x=1;', missing.status);
}
{
  const two = 'async createPanel(a){return 1}async createPanel(b){return 2}';
  const r = patchHostText(two);
  check('two anchors are refused rather than guessed at',
    r.status === 'anchor-ambiguous' && r.text === two, r.status);
}
{
  const noBody = 'async createPanel(e,t)';
  const r = patchHostText(noBody);
  check('a missing body brace is refused', r.status === 'body-missing', r.status);
}
{
  // A string in the parameter list would break the brace scan; the scanner
  // must not silently patch after a wrong position.
  const weird = 'async createPanel(e=")"){return 1}';
  const r = patchHostText(weird);
  check('a parameter list the scan cannot follow is refused',
    r.status === 'body-missing' || r.status === 'anchor-missing', r.status);
}

// ---- the injected code itself ---------------------------------------------
const bodyOf = () =>
  hostSnippet().split(HOST_OPEN).join('').split(HOST_CLOSE).join('')
    .split(HOST_GEN).join('');
const run = (panels, args) => {
  const fn = new Function(bodyOf());
  const self = { panelComms: new Map(panels) };
  return { out: fn.apply(self, args), self };
};

function panel(title) {
  return { title, revealed: 0, reveal() { this.revealed += 1; } };
}

{
  const blank = panel('Claude Code');
  const { out } = run([[blank, {}]], [undefined, undefined, 'x']);
  check('a blank panel is revealed instead of created',
    blank.revealed === 1 && out && out.startedInNewColumn === false);
}

{
  const real = panel('Rewrite the parser');
  const { out } = run([[real, {}]], [undefined, undefined, 'x']);
  check('a titled session is not reused',
    real.revealed === 0 && out === undefined);
}

{
  const blank = panel('Claude Code');
  const { out } = run([[blank, {}]], ['session-id', undefined, 'x']);
  check('an explicit session open is untouched',
    blank.revealed === 0 && out === undefined);
}

{
  // "Open in New Window" passes two arguments and moves the editor afterwards:
  // revealing a tab there would move the user's existing blank conversation.
  const blank = panel('Claude Code');
  const { out } = run([[blank, {}]], [undefined, undefined]);
  check('the new-window path is left alone',
    blank.revealed === 0 && out === undefined);
}

{
  // chat-kit's template-tab handoff spawns its fresh conversation with
  // `primaryEditor.open(void 0, prompt)` — a call that already knows what the
  // conversation is for must not be redirected to the blank template.
  const blank = panel('Claude Code');
  const { out } = run([[blank, {}]], [undefined, 'the first prompt', 'x']);
  check('a prompt-carrying open is never intercepted',
    blank.revealed === 0 && out === undefined);
}

{
  const fn = new Function(bodyOf());
  const out = fn.apply({}, [undefined, undefined, 'x']);
  check('a host without panelComms does not throw', out === undefined);
}

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
