// `chat-kit-cleanup.cjs --soft`: the revert the host guard runs when the VS
// Code extension was disabled or uninstalled outside its own restore command.
// A full run deletes records; --soft must strip the patches, disable the
// plugin flag and keep every installed file, including this script.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const EXT = require('./helpers').EXT;
const asset = path.join(EXT, 'assets/chat-kit-cleanup.cjs');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chatkit-soft-'));
const home = path.join(root, 'home');
const claude = path.join(root, 'claude');
const dir = path.join(home, '.vscode', 'extensions', 'anthropic.claude-code-9.9.9');
fs.mkdirSync(path.join(dir, 'webview'), { recursive: true });
fs.mkdirSync(claude, { recursive: true });

// A pristine bundle plus just enough of our markers for the strip to identify
// the file as ours; the real strip logic is exercised by cleanup.test.js.
const wbase = 'var b=2;';
const wpatched = wbase + '\n;/*cc-changed-files-card-gen91*/';
fs.writeFileSync(path.join(dir, 'webview', 'index.js'), wpatched);
const hbase = 'x();';
const hpatched = hbase + '\n;/*cc-cf-host-fn*/' +
  '/*cc-cf-host-guard*/try{}catch(e){}\n;/*cc-cf-host-guard-end*/' +
  'function ccV(){return require("vscode");}\n;/*cc-cf-host-fn-end*/\n';
fs.writeFileSync(path.join(dir, 'extension.js'), hpatched);

fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({
  enabledPlugins: { 'claude-chat-kit@personal': true, 'other@personal': true },
}, null, 2));
const cache = path.join(claude, 'plugins', 'cache', 'personal', 'claude-chat-kit', '1.1.3');
fs.mkdirSync(cache, { recursive: true });
fs.writeFileSync(path.join(cache, 'plugin.json'), '{}');
const state = path.join(claude, 'hooks', '.changed-files-state');
fs.mkdirSync(state, { recursive: true });
fs.writeFileSync(path.join(state, 'capability.json'), '{"sessions":{}}');
fs.writeFileSync(path.join(state, 'hosts.json'), JSON.stringify([{ pid: 1 }, { pid: process.pid }]));

const run = cp.spawnSync(process.execPath, [asset, '--soft', '--pid', String(process.pid)], {
  env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: claude },
  encoding: 'utf8',
});
check('soft run exits 0', run.status === 0, run.stderr.slice(0, 200));

check('webview patch stripped', fs.readFileSync(path.join(dir, 'webview', 'index.js'), 'utf8') === wbase);
check('host patch stripped', fs.readFileSync(path.join(dir, 'extension.js'), 'utf8') === hbase);
const s = JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf8'));
check('our plugin flag is false', s.enabledPlugins['claude-chat-kit@personal'] === false);
check('another plugin flag untouched', s.enabledPlugins['other@personal'] === true);
check('plugin cache kept', fs.existsSync(path.join(cache, 'plugin.json')));
check('capability claim withdrawn', !fs.existsSync(path.join(state, 'capability.json')));
const hosts = JSON.parse(fs.readFileSync(path.join(state, 'hosts.json'), 'utf8'));
check('only the handed-over pid leaves hosts.json', hosts.length === 1 && hosts[0].pid === 1);
check('cleanup script itself survives', fs.existsSync(asset));

fs.rmSync(root, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
