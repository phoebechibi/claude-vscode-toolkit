#!/usr/bin/env node
// Standalone cleanup for "Claude Changed Files Card" (managed by the
// VS Code extension; safe to run after the VSIX has been uninstalled).
//
//   node ~/.claude/hooks/changed-files-card-cleanup.cjs
//
// Removes both halves of the feature:
//   - Claude plugin changed-files-card@personal: enabled flag, installed
//     record, cache copy, personal-marketplace source entry;
//   - legacy pre-plugin design: direct settings.json hook registrations and
//     ~/.claude/hooks/changed-files.js;
//   - webview patches in every anthropic.claude-code-* bundle (restored from
//     index.js.ccbak or stripped surgically);
//   - state cache, live-host markers and this script.
// Idempotent; touches nothing it cannot identify as ours.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
const settingsPath = path.join(home, 'settings.json');
const pluginsHome = path.join(home, 'plugins');
const PLUGIN_NAME = 'changed-files-card';
const PLUGIN_ID = PLUGIN_NAME + '@personal';
const legacyHook = path.join(home, 'hooks', 'changed-files.js');
const stateDir = path.join(home, 'hooks', '.changed-files-state');
const selfPath = __filename;

function log(m) { console.log('[changed-files-card] ' + m); }
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, d) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* */ } }

function stripBundle(src) {
  let out = src;
  const snip =
    'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
  for (const m of ['/*cc-cf-open-a*/', '/*cc-cf-open-b*/', '/*cc-cf-open-c*/', '/*cc-cf-open*/']) {
    out = out.split(m + snip).join('');
  }
  out = out.split('sendInput($,J,Z,X){/*cc-cf-open*/').join('sendInput($,J,Z,X){');
  out = out.replace(/\n?;?\/\*cc-changed-files-card-start\*\/[\s\S]*?\/\*cc-changed-files-card-end\*\/\s*\n?/g, '\n');
  return out;
}

function restoreBundles() {
  const roots = ['.vscode', '.vscode-insiders', '.cursor'].map((d) =>
    path.join(os.homedir(), d, 'extensions'));
  for (const root of roots) {
    let names;
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      if (!name.startsWith('anthropic.claude-code-')) continue;
      const file = path.join(root, name, 'webview', 'index.js');
      const backup = file + '.ccbak';
      if (!fs.existsSync(file)) continue;
      const cur = fs.readFileSync(file, 'utf8');
      const ours = /cc-cf-open|cc-changed-files-card/.test(cur);
      if (!ours) continue; // not our patch: never overwrite with a stale backup
      if (fs.existsSync(backup)) {
        fs.copyFileSync(backup, file);
        fs.unlinkSync(backup);
        log('restored ' + name + ' from backup');
      } else {
        fs.writeFileSync(file, stripBundle(cur));
        log('stripped patch from ' + name);
      }
    }
  }
}

function removePlugin() {
  // settings flag
  const s = readJson(settingsPath);
  if (s && typeof s === 'object') {
    let changed = false;
    if (s.enabledPlugins && PLUGIN_ID in s.enabledPlugins) {
      delete s.enabledPlugins[PLUGIN_ID];
      changed = true;
    }
    // legacy direct registrations
    if (s.hooks && typeof s.hooks === 'object') {
      for (const ev of Object.keys(s.hooks)) {
        const arr = s.hooks[ev];
        if (!Array.isArray(arr)) continue;
        const kept = arr
          .map((g) => ({ ...g, hooks: (g.hooks || []).filter(
            (h) => !String(h.command || '').includes('changed-files.js')) }))
          .filter((g) => g.hooks.length > 0);
        if (kept.length !== arr.length) changed = true;
        if (kept.length) s.hooks[ev] = kept; else delete s.hooks[ev];
      }
      if (s.hooks && typeof s.hooks === 'object' && Object.keys(s.hooks).length === 0) {
        delete s.hooks;
        changed = true;
      }
    }
    if (changed) writeJson(settingsPath, s);
  }

  // installed record + cache
  const ip = path.join(pluginsHome, 'installed_plugins.json');
  const installed = readJson(ip);
  if (installed?.plugins && PLUGIN_ID in installed.plugins) {
    delete installed.plugins[PLUGIN_ID];
    writeJson(ip, installed);
    log('plugin install record removed');
  }
  rmrf(path.join(pluginsHome, 'cache', 'personal', PLUGIN_NAME));

  // personal marketplace source entry (directory marketplace is shared)
  const known = readJson(path.join(pluginsHome, 'known_marketplaces.json'));
  const marketPath =
    known?.personal?.installLocation ||
    known?.personal?.source?.path ||
    path.join(os.homedir(), '.agents', 'claude-plugins', 'personal-marketplace');
  const mj = path.join(marketPath, '.claude-plugin', 'marketplace.json');
  const m = readJson(mj);
  if (m && Array.isArray(m.plugins)) {
    const rest = m.plugins.filter((p) => p?.name !== PLUGIN_NAME);
    if (rest.length !== m.plugins.length) {
      m.plugins = rest;
      writeJson(mj, m);
      log('marketplace entry removed');
    }
  }
  rmrf(path.join(marketPath, 'plugins', PLUGIN_NAME));
}

removePlugin();
restoreBundles();
try {
  const head = fs.readFileSync(legacyHook, 'utf8').slice(0, 400);
  if (head.includes('managed by the')) { fs.unlinkSync(legacyHook); log('legacy hook script removed'); }
} catch { /* absent/unmanaged */ }
rmrf(stateDir);
try { fs.unlinkSync(selfPath); log('removed this cleanup script'); } catch { /* */ }
log('done. Reload the VS Code window to release the old webview bundle.');
