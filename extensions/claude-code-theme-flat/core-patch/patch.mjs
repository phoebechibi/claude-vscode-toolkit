#!/usr/bin/env node
// Idempotent workbench patch for the "Claude Code Midnight Flat" theme.
//
// VS Code 1.142 renders every pane as a rounded "floating island" whose stroke
// is driven by the new `surface.border` token. The primary sidebar and the
// auxiliary (secondary) bar share that single token, so a color theme cannot
// remove only the secondary stroke. This script injects one scoped CSS rule
// that blanks the floating-card edge color on `.part.auxiliarybar` ONLY,
// leaving the primary sidebar stroke intact.
//
// The target file is checksummed by VS Code, so after patching we recompute
// the sha256/base64 (no padding) entry in product.json to avoid the
// "installation appears to be corrupt" warning.
//
//   node patch.mjs            apply (idempotent; re-run after every VS Code update)
//   node patch.mjs --check    report status only, change nothing
//   node patch.mjs --restore  remove the injected block and restore the checksum
//
// Override the app location with VSCODE_APP if VS Code is not in /Applications.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const APP =
  process.env.VSCODE_APP ||
  "/Applications/Visual Studio Code.app/Contents/Resources/app";
const CSS_REL = "vs/workbench/workbench.desktop.main.css";
const CSS_PATH = path.join(APP, "out", CSS_REL);
const PRODUCT_PATH = path.join(APP, "product.json");

const MARK_START = "/*cc-flat-secondary-border-start*/";
const MARK_END = "/*cc-flat-secondary-border-end*/";

// Single source of truth: the same snippet is used by the extension's
// auto-repair (extension.js). Keep it in resources/inject.css.
const HERE = path.dirname(new URL(import.meta.url).pathname);
const INJECT_BODY = fs.readFileSync(
  path.join(HERE, "..", "resources", "inject.css"),
  "utf8"
).trim();
const INJECT = `\n${MARK_START}\n${INJECT_BODY}\n${MARK_END}\n`;

const BLOCK_RE = new RegExp(
  "\\n?" + MARK_START.replace(/\*/g, "\\*") + "[\\s\\S]*?" + MARK_END.replace(/\*/g, "\\*") + "\\n?"
);

function sha256b64(buf) {
  return crypto.createHash("sha256").update(buf).digest("base64").replace(/=+$/, "");
}

function expectFiles() {
  for (const f of [CSS_PATH, PRODUCT_PATH]) {
    if (!fs.existsSync(f)) {
      console.error(`[flat-border] missing: ${f}`);
      console.error("Set VSCODE_APP to your Visual Studio Code.app/.../Resources/app path.");
      process.exit(2);
    }
  }
}

function isPatched(css) {
  return css.includes(MARK_START) && css.includes(MARK_END);
}

function writeChecksum() {
  const sum = sha256b64(fs.readFileSync(CSS_PATH));
  let prod = fs.readFileSync(PRODUCT_PATH, "utf8");
  const re = new RegExp(
    `("${CSS_REL.replace(/[/.]/g, (m) => (m === "." ? "\\." : "/"))}"\\s*:\\s*")[^"]*(")`
  );
  if (!re.test(prod)) {
    console.error("[flat-border] checksum key not found in product.json; left untouched");
    return;
  }
  prod = prod.replace(re, `$1${sum}$2`);
  fs.writeFileSync(PRODUCT_PATH, prod);
  console.log(`[flat-border] checksum -> ${sum}`);
}

function backup(p) {
  const bak = p + ".ccbak";
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(p, bak);
    console.log(`[flat-border] backup ${path.basename(p)} -> ${path.basename(bak)}`);
  }
}

function apply() {
  expectFiles();
  let css = fs.readFileSync(CSS_PATH, "utf8");
  if (isPatched(css)) {
    // Normalize: replace any previously injected block with the current one.
    css = css.replace(BLOCK_RE, "\n");
    console.log("[flat-border] updating previously injected block.");
  }
  // Anchor sanity: bail rather than patch blind if the floating design moved.
  if (!css.includes("floating-card-edge-color") || !css.includes(".part.auxiliarybar")) {
    console.error("[flat-border] expected floating-panel anchors missing — new VS Code shape? Skipping.");
    process.exit(3);
  }
  backup(CSS_PATH);
  backup(PRODUCT_PATH);
  fs.writeFileSync(CSS_PATH, css.replace(/\s*$/, "") + INJECT);
  writeChecksum();
  console.log("[flat-border] applied. Fully QUIT VS Code (Cmd+Q) and reopen.");
}

function restore() {
  expectFiles();
  let css = fs.readFileSync(CSS_PATH, "utf8");
  if (!isPatched(css)) {
    console.log("[flat-border] not present; nothing to restore.");
    return;
  }
  fs.writeFileSync(CSS_PATH, css.replace(BLOCK_RE, "\n").replace(/\s*$/, "\n"));
  writeChecksum();
  console.log("[flat-border] restored. Fully QUIT and reopen VS Code.");
}

function check() {
  expectFiles();
  const css = fs.readFileSync(CSS_PATH, "utf8");
  const patched = isPatched(css);
  const live = sha256b64(fs.readFileSync(CSS_PATH));
  const prod = JSON.parse(fs.readFileSync(PRODUCT_PATH, "utf8"));
  const recorded = prod.checksums?.[CSS_REL];
  console.log(`patched : ${patched}`);
  console.log(`checksum: ${recorded === live ? "matches" : "MISMATCH (corrupt warning will show)"}`);
}

const arg = process.argv[2];
if (arg === "--check") check();
else if (arg === "--restore") restore();
else apply();
