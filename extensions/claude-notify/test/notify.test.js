// Tests for the click-target resolver in assets/plugin/scripts/notify.js.
// Runs without VS Code: the hook script is plain CommonJS and exports its
// window-lookup helpers when required instead of being the entry point.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const n = require(path.join(__dirname, "..", "assets", "plugin", "scripts", "notify.js"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-notify-test-"));
let checks = 0;

function eq(actual, expected, label) {
  assert.equal(actual, expected, label);
  checks++;
}

function deep(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  checks++;
}

const real = (p) => fs.realpathSync(p);

try {
  // -- user-data-dir parsing -------------------------------------------------
  eq(
    n.parseUserDataDir(
      "Code Helper (Plugin) --type=utility --user-data-dir=/Users/a b/Library/Application Support/Code --standard-schemes=x",
    ),
    "/Users/a b/Library/Application Support/Code",
    "unquoted path with spaces stops at the next option",
  );
  eq(
    n.parseUserDataDir('x --user-data-dir="/Users/a b/Code" --foo'),
    "/Users/a b/Code",
    "quoted path",
  );
  eq(n.parseUserDataDir("x --user-data-dir=/Users/plain"), "/Users/plain", "path at end");
  eq(n.parseUserDataDir("no user data dir here"), "", "absent");

  // -- file URIs -------------------------------------------------------------
  eq(n.fileUriToPath("file:///Users/a%20b/Code"), "/Users/a b/Code", "decode");
  eq(n.fileUriToPath("file://localhost/Users/x"), "/Users/x", "localhost prefix");
  eq(n.fileUriToPath("vscode-remote://ssh-remote/Users/x"), "", "remote URI ignored");

  // -- .code-workspace parsing ----------------------------------------------
  const wsDir = path.join(tmp, "ws");
  const projA = path.join(wsDir, "projA");
  const projB = path.join(wsDir, "projB");
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  const wsFile = path.join(wsDir, "demo.code-workspace");
  fs.writeFileSync(
    wsFile,
    `{
  // multi-root
  "folders": [
    { "path": "projA" },
    { "path": "projB" },
  ],
}`,
  );
  deep(n.workspaceFolders(wsFile), [projA, projB], "workspace folders");

  // -- storage.json -> window roots -----------------------------------------
  const userDataDir = path.join(tmp, "userdata");
  const storageDir = path.join(userDataDir, "User", "globalStorage");
  fs.mkdirSync(storageDir, { recursive: true });
  const root = path.join(tmp, "repo");
  const sub = path.join(root, "projA");
  fs.mkdirSync(sub, { recursive: true });

  const writeStorage = (windowsState) => {
    fs.writeFileSync(
      path.join(storageDir, "storage.json"),
      JSON.stringify({ windowsState }),
    );
  };
  const host = { bundle: "com.microsoft.VSCode", appPath: "", userDataDir };

  // A single-folder window: a cwd below it resolves to the opened root.
  writeStorage({ openedWindows: [{ folder: `file://${root}` }] });
  eq(n.focusTarget(host, path.join(sub, "src")), real(root), "subdir -> open root");
  eq(n.focusTarget(host, path.join(tmp, "outside")), "", "outside -> fallback");

  // A multi-root workspace: opening the workspace file focuses its window.
  writeStorage({ openedWindows: [{ workspace: `file://${wsFile}` }] });
  eq(n.focusTarget(host, path.join(projA, "src")), real(wsFile), "workspace folder -> workspace file");

  // The most specific containing root wins.
  const roots = [
    { matchPath: real(root), openTarget: real(root) },
    { matchPath: real(sub), openTarget: real(wsFile) },
  ];
  eq(n.bestWindowRoot(path.join(sub, "src"), roots), real(wsFile), "longest root wins");
  eq(n.bestWindowRoot(path.join(root, "other"), roots), real(root), "parent fallback");
  eq(n.bestWindowRoot(`${root}2/x`, roots), "", "path boundary");

  // A torn or absent storage file must degrade to "no root", not throw.
  fs.writeFileSync(path.join(storageDir, "storage.json"), "{not json");
  eq(n.focusTarget(host, sub), "", "torn storage -> fallback");
  eq(n.focusTarget({ ...host, userDataDir: "" }, sub), "", "no user data dir -> fallback");

  console.log(`notify.test.js: ${checks} checks passed`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
