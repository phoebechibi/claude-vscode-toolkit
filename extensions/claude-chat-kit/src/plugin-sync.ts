/**
 * Syncs the Claude-side half as a native Claude Code plugin
 * (`claude-chat-kit@personal`) in the user's local directory marketplace,
 * mirroring how claude-notify is installed. The VS Code extension is the
 * installer/owner; the user can also enable/disable/uninstall it through
 * Claude's own plugin UI, and that choice is respected on later activations.
 *
 * Files touched:
 *   <personal marketplace>/plugins/claude-chat-kit/**      (published source)
 *   <personal marketplace>/.claude-plugin/marketplace.json (one array entry)
 *   ~/.claude/plugins/known_marketplaces.json              (personal entry)
 *   ~/.claude/plugins/installed_plugins.json               (one plugin entry)
 *   ~/.claude/plugins/cache/personal/claude-chat-kit/*     (installed copy)
 *   ~/.claude/settings.json: enabledPlugins + extraKnownMarketplaces
 *
 * All writes are atomic (tmp + rename). An existing shared JSON file that
 * fails to parse is NEVER replaced with a default object — doing so while a
 * concurrent writer has the file half-flushed would erase every other
 * plugin's records. The sync aborts and retries on the next activation.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type * as vscode from "vscode";

const PLUGIN_NAME = "claude-chat-kit";
const MARKET = "personal";
export const PLUGIN_ID = `${PLUGIN_NAME}@${MARKET}`;
/** Pre-0.8.0 name; its plugin artifacts are purged on activation so two hook
 *  registrations never run side by side. */
const LEGACY_PLUGIN_NAME = "changed-files-card";
const LEGACY_PLUGIN_ID = `${LEGACY_PLUGIN_NAME}@${MARKET}`;
const DEFAULT_MARKET_ROOT = path.join(
  os.homedir(),
  ".agents",
  "claude-plugins",
  "personal-marketplace",
);

export function claudeHome(): string {
  const cfg = process.env.CLAUDE_CONFIG_DIR;
  return cfg && cfg.trim() ? cfg : path.join(os.homedir(), ".claude");
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Parse existing JSON or throw — torn writes must never become defaults. */
function readJsonStrict(file: string, label: string): any {
  const d = readJson(file);
  if (d === null) {
    throw new Error(`${label} exists but is not parseable; skipping sync this round`);
  }
  return d;
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/**
 * String-aware JSONC stripper: removes // and /* *\/ comments only outside
 * string literals (a naive regex mangles "file:///x"). Returns JSON text.
 */
function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  const n = text.length;
  let inString = false;
  while (i < n) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < n && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function readSettings(file: string): any {
  const raw = fs.readFileSync(file, "utf8");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(stripJsonComments(raw));
  }
}

function marketRoot(): string {
  const knownFile = path.join(claudeHome(), "plugins", "known_marketplaces.json");
  let d: any = null;
  try {
    d = JSON.parse(fs.readFileSync(knownFile, "utf8"));
  } catch {
    d = null;
  }
  const p = d?.[MARKET]?.installLocation || d?.[MARKET]?.source?.path;
  return typeof p === "string" && p.trim() ? p : DEFAULT_MARKET_ROOT;
}

function rmrf(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

function copyTree(src: string, dst: string): void {
  rmrf(dst);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

function pluginVersion(assetsPlugin: string): string {
  const d = readJson(path.join(assetsPlugin, ".claude-plugin", "plugin.json"));
  return typeof d?.version === "string" ? d.version : "1.0.0";
}

/** Hash of every shipped plugin file — the real "has the cache gone stale" key. */
function pluginContentHash(assetsPlugin: string): string {
  const h = crypto.createHash("sha256");
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else h.update(name).update(fs.readFileSync(p));
    }
  };
  walk(assetsPlugin);
  return h.digest("hex").slice(0, 16);
}

function ensureMarketplaceKnown(root: string, settings: any): void {
  const knownFile = path.join(claudeHome(), "plugins", "known_marketplaces.json");
  let known: any = {};
  try {
    known = JSON.parse(fs.readFileSync(knownFile, "utf8"));
    if (!known || typeof known !== "object") known = {};
  } catch {
    // Absent is fine; an existing-but-corrupt file is left for the user.
    if (fs.existsSync(knownFile)) return;
  }
  if (!known[MARKET] || known[MARKET]?.source?.path !== root) {
    known[MARKET] = {
      source: { source: "directory", path: root },
      installLocation: root,
      lastUpdated: new Date().toISOString(),
    };
    writeJsonAtomic(knownFile, known);
  }

  const extra = settings.extraKnownMarketplaces;
  if (!extra || typeof extra !== "object" || !extra[MARKET]) {
    settings.extraKnownMarketplaces = {
      ...(extra && typeof extra === "object" ? extra : {}),
      [MARKET]: { source: { source: "directory", path: root } },
    };
  }
}

function ensureMarketplaceEntry(root: string, description: string): void {
  const file = path.join(root, ".claude-plugin", "marketplace.json");
  let d: any;
  if (fs.existsSync(file)) {
    d = readJsonStrict(file, "marketplace.json");
  } else {
    d = { name: MARKET, owner: { name: os.userInfo().username }, plugins: [] };
  }
  if (!Array.isArray(d.plugins)) d.plugins = [];
  const entry = { name: PLUGIN_NAME, source: `./plugins/${PLUGIN_NAME}`, description };
  const i = d.plugins.findIndex((p: any) => p?.name === PLUGIN_NAME);
  if (i >= 0) d.plugins[i] = { ...d.plugins[i], ...entry };
  else d.plugins.push(entry);
  writeJsonAtomic(file, d);
}

/** JSON.parse cannot preserve comments; back such files up before a rewrite. */
function backupSettingsIfCommented(raw: string, file: string): void {
  if (stripJsonComments(raw) === raw) return;
  const bak = file + ".ccf-bak";
  if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
}

function editSettings(mut: (d: any) => boolean): boolean {
  const file = path.join(claudeHome(), "settings.json");
  let d: any = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8");
    backupSettingsIfCommented(raw, file);
    d = raw.trim() ? (JSON.parse(stripJsonComments(raw)) ) : {};
  }
  if (typeof d !== "object" || d === null) d = {};
  const before = JSON.stringify(d);
  const changed = mut(d);
  if (changed || JSON.stringify(d) !== before) {
    writeJsonAtomic(file, d);
    return true;
  }
  return false;
}

function setPluginFlag(value: boolean | null): void {
  editSettings((d) => {
    const cur = d.enabledPlugins && typeof d.enabledPlugins === "object" ? d.enabledPlugins : {};
    if (value === null) {
      if (!(PLUGIN_ID in cur)) return false;
      delete cur[PLUGIN_ID];
    } else {
      if (cur[PLUGIN_ID] === value) return false;
      cur[PLUGIN_ID] = value;
    }
    d.enabledPlugins = cur;
    return true;
  });
}

/** True when the user has disabled/uninstalled the plugin in Claude's own UI. */
function userOptedOut(): boolean {
  let flag: boolean | undefined;
  let installed = false;
  try {
    const s = readSettings(path.join(claudeHome(), "settings.json"));
    flag = s?.enabledPlugins?.[PLUGIN_ID];
  } catch {
    flag = undefined;
  }
  const ip = path.join(claudeHome(), "plugins", "installed_plugins.json");
  if (fs.existsSync(ip)) {
    const d = readJson(ip);
    installed = Boolean(d?.plugins?.[PLUGIN_ID]?.length);
  }
  // Explicit false = disabled; once-managed but record gone = uninstalled.
  return flag === false || (flag === undefined && !installed);
}

/**
 * Remove every artifact of the pre-rename plugin (`changed-files-card`).
 * Idempotent; runs on each activation because leaving the old plugin enabled
 * would register a second Stop/PostToolUse pair against the same host.
 */
export function removeLegacyPlugin(log: (m: string) => void): void {
  const root = marketRoot();
  const mj = path.join(root, ".claude-plugin", "marketplace.json");
  let removed = false;
  if (fs.existsSync(mj)) {
    const d = readJson(mj);
    if (d && Array.isArray(d.plugins)) {
      const rest = d.plugins.filter((p: any) => p?.name !== LEGACY_PLUGIN_NAME);
      if (rest.length !== d.plugins.length) {
        d.plugins = rest;
        writeJsonAtomic(mj, d);
        removed = true;
      }
    }
  }
  for (const dir of [
    path.join(root, "plugins", LEGACY_PLUGIN_NAME),
    path.join(claudeHome(), "plugins", "cache", MARKET, LEGACY_PLUGIN_NAME),
  ]) {
    if (fs.existsSync(dir)) {
      rmrf(dir);
      removed = true;
    }
  }
  const installedFile = path.join(claudeHome(), "plugins", "installed_plugins.json");
  if (fs.existsSync(installedFile)) {
    const installed = readJson(installedFile);
    if (installed?.plugins && LEGACY_PLUGIN_ID in installed.plugins) {
      delete installed.plugins[LEGACY_PLUGIN_ID];
      writeJsonAtomic(installedFile, installed);
      removed = true;
    }
  }
  const flagCleared = editSettings((d) => {
    const cur = d.enabledPlugins && typeof d.enabledPlugins === "object" ? d.enabledPlugins : null;
    if (!cur || !(LEGACY_PLUGIN_ID in cur)) return false;
    delete cur[LEGACY_PLUGIN_ID];
    d.enabledPlugins = cur;
    return true;
  });
  if (removed || flagCleared) log(`legacy plugin ${LEGACY_PLUGIN_ID} removed`);
}

/**
 * Publish + install + enable.
 *
 * `force` (VS Code toggle/reapply/first run) installs and enables
 * unconditionally. Automatic later activations (`force=false`) respect a
 * native disable/uninstall performed from Claude's plugin UI.
 */
export function syncPluginInstall(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
  force: boolean,
): void {
  const MANAGED_KEY = "pluginManagedOnce";

  if (!force && context.globalState.get(MANAGED_KEY) === true && userOptedOut()) {
    log("plugin disabled/uninstalled via Claude UI; leaving it alone");
    return;
  }

  const assetsPlugin = path.join(context.extensionPath, "assets", "plugin");
  const version = pluginVersion(assetsPlugin);
  const hash = pluginContentHash(assetsPlugin);
  const root = marketRoot();
  const marketPlugin = path.join(root, "plugins", PLUGIN_NAME);
  const cacheDir = path.join(
    claudeHome(),
    "plugins",
    "cache",
    MARKET,
    PLUGIN_NAME,
    version,
  );
  const stamp = path.join(cacheDir, ".cc-hash");

  // 1. Publish into the directory marketplace (content-hash gated).
  const marketStamp = path.join(marketPlugin, ".cc-hash");
  if (!fs.existsSync(marketStamp) || fs.readFileSync(marketStamp, "utf8") !== hash) {
    copyTree(assetsPlugin, marketPlugin);
    fs.writeFileSync(marketStamp, hash);
  }
  const manifest = readJson(path.join(assetsPlugin, ".claude-plugin", "plugin.json"));
  ensureMarketplaceEntry(root, String(manifest?.description ?? "Claude Chat Kit"));

  // 2. Cache copy = what CLAUDE_PLUGIN_ROOT resolves to. Refreshes whenever
  // shipped content changes, even if plugin.json's version was not bumped.
  let needCopy = true;
  try {
    needCopy = fs.readFileSync(stamp, "utf8") !== hash;
  } catch {
    /* absent */
  }
  if (needCopy) {
    const parent = path.dirname(cacheDir);
    try {
      for (const v of fs.readdirSync(parent)) {
        if (path.join(parent, v) !== cacheDir) rmrf(path.join(parent, v));
      }
    } catch {
      /* parent absent */
    }
    copyTree(assetsPlugin, cacheDir);
    fs.writeFileSync(stamp, hash);
  }

  // 3. installed_plugins.json (strict: never clobber a torn shared file).
  const installedFile = path.join(claudeHome(), "plugins", "installed_plugins.json");
  let installed: any;
  if (fs.existsSync(installedFile)) {
    installed = readJsonStrict(installedFile, "installed_plugins.json");
    if (!installed.plugins || typeof installed.plugins !== "object") installed.plugins = {};
  } else {
    installed = { version: 2, plugins: {} };
  }
  const now = new Date().toISOString();
  const prev = Array.isArray(installed.plugins[PLUGIN_ID])
    ? installed.plugins[PLUGIN_ID][0]
    : null;
  installed.plugins[PLUGIN_ID] = [
    {
      scope: "user",
      installPath: cacheDir,
      version,
      installedAt: prev?.installedAt ?? now,
      lastUpdated: now,
    },
  ];
  writeJsonAtomic(installedFile, installed);

  // 4. settings.json: marketplace registration + enabled flag.
  editSettings((d) => {
    const before = JSON.stringify(d);
    ensureMarketplaceKnown(root, d);
    const cur = d.enabledPlugins && typeof d.enabledPlugins === "object" ? d.enabledPlugins : {};
    cur[PLUGIN_ID] = true;
    d.enabledPlugins = cur;
    return JSON.stringify(d) !== before;
  });

  void context.globalState.update(MANAGED_KEY, true);
  log(`plugin ${PLUGIN_ID} ${needCopy ? "installed" : "enabled"} (${version}/${hash.slice(0, 7)})`);
}

/** Disable only: installed files stay, matching native plugin semantics. */
export function setPluginDisabled(): void {
  setPluginFlag(false);
}

/** Physical uninstall of every Claude-side artifact the extension owns. */
export function uninstallPluginArtifacts(log: (m: string) => void): void {
  setPluginFlag(null);

  const root = marketRoot();
  const mj = path.join(root, ".claude-plugin", "marketplace.json");
  if (fs.existsSync(mj)) {
    const d = readJson(mj);
    if (d && Array.isArray(d.plugins)) {
      const rest = d.plugins.filter((p: any) => p?.name !== PLUGIN_NAME);
      if (rest.length !== d.plugins.length) {
        d.plugins = rest;
        writeJsonAtomic(mj, d);
      }
    }
  }
  rmrf(path.join(root, "plugins", PLUGIN_NAME));

  const installedFile = path.join(claudeHome(), "plugins", "installed_plugins.json");
  if (fs.existsSync(installedFile)) {
    const installed = readJson(installedFile);
    if (installed?.plugins && PLUGIN_ID in installed.plugins) {
      delete installed.plugins[PLUGIN_ID];
      writeJsonAtomic(installedFile, installed);
    }
  }
  rmrf(path.join(claudeHome(), "plugins", "cache", MARKET, PLUGIN_NAME));
  log(`plugin ${PLUGIN_ID} uninstalled`);
}

/**
 * One-time migration from the pre-plugin design (direct settings.json hook
 * registrations + ~/.claude/hooks/changed-files.js). Safe to run repeatedly.
 */
export function migrateLegacyHooks(log: (m: string) => void): void {
  const settingsFile = path.join(claudeHome(), "settings.json");
  if (!fs.existsSync(settingsFile)) return;

  let d: any;
  let raw = "";
  try {
    raw = fs.readFileSync(settingsFile, "utf8");
    d = readSettings(settingsFile);
  } catch {
    return; // unreadable: do not touch it
  }
  if (!d.hooks || typeof d.hooks !== "object") return;

  let changed = false;
  for (const ev of Object.keys(d.hooks)) {
    const arr = d.hooks[ev];
    if (!Array.isArray(arr)) continue;
    const kept = arr
      .map((g: any) => ({
        ...g,
        hooks: (Array.isArray(g.hooks) ? g.hooks : []).filter(
          (h: any) => !String(h?.command ?? "").includes("hooks/changed-files.js"),
        ),
      }))
      .filter((g: any) => g.hooks.length > 0);
    if (kept.length !== arr.length) changed = true;
    if (kept.length) d.hooks[ev] = kept;
    else delete d.hooks[ev];
  }
  if (d.hooks && typeof d.hooks === "object" && Object.keys(d.hooks).length === 0) {
    delete d.hooks;
    changed = true;
  }
  if (changed) {
    backupSettingsIfCommented(raw, settingsFile);
    writeJsonAtomic(settingsFile, d);
    log("legacy direct hook registrations removed");
  }

  const legacy = path.join(claudeHome(), "hooks", "changed-files.js");
  try {
    const head = fs.readFileSync(legacy, "utf8").slice(0, 400);
    if (head.includes("managed by the")) {
      fs.unlinkSync(legacy);
      log("legacy hook script removed");
    }
  } catch {
    /* absent or unmanaged same-named file: leave it */
  }
}
