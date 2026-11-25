// Shared paths for the node suites. Everything is repo-relative so the tests
// survive a reboot (they used to live in /tmp) and run on any machine.
const fs = require('fs');
const os = require('os');
const path = require('path');

/** The extension root (this file's parent). */
const EXT = path.join(__dirname, '..');
/** Build products and logs: gitignored, recreated by run.sh. */
const ART = path.join(__dirname, '.artifacts');

/**
 * The installed official Claude Code extension, newest by mtime. The suites
 * that patch a real bundle read it from here and skip when it is absent.
 */
function liveExtension() {
  const dir = path.join(os.homedir(), '.vscode', 'extensions');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const hits = names
    .filter((n) => n.startsWith('anthropic.claude-code-'))
    .map((n) => path.join(dir, n))
    .filter((p) => fs.existsSync(path.join(p, 'webview', 'index.js')))
    .map((p) => ({ p, t: fs.statSync(p).mtimeMs }))
    .sort((a, b) => a.t - b.t);
  return hits.length ? hits[hits.length - 1].p : null;
}

/**
 * Why a bundle would not parse, or null when it does. Since 2.1.332 the
 * webview is loaded as an ES module and its bundle carries `import.meta.url`,
 * which `new Function` / `vm.Script` reject as "outside a module" — the same
 * false negative that made the installer roll every patch of that build back.
 * Mask the token and retry inside an async body (top-level await), exactly as
 * the extension's own `parses()` gate does.
 */
function parseError(code) {
  const script = code.replace(/\bimport\.meta\b/g, 'globalThis');
  try {
    new (require('vm').Script)(script);
    return null;
  } catch (e) {
    try {
      new (require('vm').Script)('(async()=>{' + script + '\n})');
      return null;
    } catch {
      return e.message;
    }
  }
}

fs.mkdirSync(ART, { recursive: true });

module.exports = { EXT, ART, liveExtension, parseError };
