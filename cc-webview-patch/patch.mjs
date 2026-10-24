#!/usr/bin/env node
// Applies the "changed-files card" patch to every installed
// anthropic.claude-code-* VS Code extension. Idempotent and re-runnable after
// an official update: the update lays down a fresh webview/index.js, and this
// script simply patches it again. Never patches blind — if the minified anchor
// is missing (new bundle shape), it reports and skips that version.
//
//   node patch.mjs            apply to all installed versions
//   node patch.mjs --check    report patch status only
//   node patch.mjs --restore  restore original bundles from backup
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MARKER_OPEN = "/*cc-changed-files-card-start*/";
const MARKER_RPC = "/*cc-cf-open*/";
const HERE = path.dirname(new URL(import.meta.url).pathname);
const RENDERER = fs.readFileSync(path.join(HERE, "card-renderer.js"), "utf8");

// Registers window.__ccFileOpen on the RPC class the first time the session
// sends input (which always happens before a completion card can be clicked),
// then leaves original behaviour untouched.
const ANCHOR = 'sendInput($,J,Z,X){this.send({type:"io_message"';
const REPLACEMENT =
  'sendInput($,J,Z,X){' +
  MARKER_RPC +
  'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});' +
  'this.send({type:"io_message"';

function installedDirs() {
  const root = path.join(os.homedir(), ".vscode", "extensions");
  let entries;
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  return entries
    .filter((d) => d.startsWith("anthropic.claude-code-"))
    .map((d) => path.join(root, d))
    .filter((d) => fs.existsSync(path.join(d, "webview", "index.js")))
    .sort();
}

function statusOf(file) {
  const src = fs.readFileSync(file, "utf8");
  return {
    card: src.includes(MARKER_OPEN),
    rpc: src.includes(MARKER_RPC),
    anchor: src.includes(ANCHOR),
  };
}

function apply(dir, { check }) {
  const file = path.join(dir, "webview", "index.js");
  const backup = file + ".ccbak";
  const version = path.basename(dir).replace("anthropic.claude-code-", "");
  const st = statusOf(file);

  if (st.card && st.rpc) {
    console.log(`  ✓ ${version} already patched`);
    return;
  }
  if (check) {
    console.log(`  · ${version} NOT patched (card=${st.card} rpc=${st.rpc})`);
    return;
  }

  // Half-patched (e.g. interrupted mid-write): restore and start over.
  if ((st.card || st.rpc) && fs.existsSync(backup)) {
    fs.copyFileSync(backup, file);
  }

  const src = fs.readFileSync(file, "utf8");
  if (!src.includes(ANCHOR)) {
    console.log(
      `  ✗ ${version}: anchor not found (new/changed bundle?) — skipped, ` +
        `update patch.mjs for this version`,
    );
    return;
  }
  const occurrences = src.split(ANCHOR).length - 1;
  if (occurrences !== 1) {
    console.log(`  ✗ ${version}: anchor appears ${occurrences}×, expected 1 — skipped`);
    return;
  }

  if (!fs.existsSync(backup)) fs.writeFileSync(backup, src);

  const patched = src.replace(ANCHOR, REPLACEMENT).replace(/\s*$/, "") + "\n;" + RENDERER;
  fs.writeFileSync(file, patched);
  console.log(`  ✓ ${version} patched (backup: webview/index.js.ccbak)`);
}

function restore(dir) {
  const file = path.join(dir, "webview", "index.js");
  const backup = file + ".ccbak";
  const version = path.basename(dir).replace("anthropic.claude-code-", "");
  if (!fs.existsSync(backup)) {
    console.log(`  · ${version}: no backup, nothing to restore`);
    return;
  }
  fs.copyFileSync(backup, file);
  fs.unlinkSync(backup);
  console.log(`  ✓ ${version} restored`);
}

const mode = process.argv.includes("--restore")
  ? "restore"
  : process.argv.includes("--check")
    ? "check"
    : "apply";
const dirs = installedDirs();
if (!dirs.length) {
  console.log("No anthropic.claude-code extension found under ~/.vscode/extensions.");
  process.exit(1);
}
console.log(
  { apply: "Applying", check: "Checking", restore: "Restoring" }[mode] +
    " changed-files card patch:",
);
for (const d of dirs) {
  if (mode === "restore") restore(d);
  else apply(d, { check: mode === "check" });
}
