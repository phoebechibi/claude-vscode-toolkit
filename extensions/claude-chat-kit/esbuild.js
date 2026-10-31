const esbuild = require("esbuild");
const path = require("path");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const extOptions = {
  entryPoints: [path.join(__dirname, "src", "extension.ts")],
  bundle: true,
  outfile: path.join(__dirname, "dist", "extension.js"),
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node20",
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

/**
 * Browser bundle appended verbatim to the official webview's index.js. Must
 * stay a self-contained IIFE (inlining highlight.js). The banner/footer
 * comments are the segment markers the patcher uses for presence checks and
 * clean removal, and carry the third-party attribution.
 */
const polishOptions = {
  entryPoints: [path.join(__dirname, "media-src", "polish.ts")],
  bundle: true,
  outfile: path.join(__dirname, "media", "chat-polish.js"),
  format: "iife",
  platform: "browser",
  target: "chrome120",
  sourcemap: false,
  minify: production,
  legalComments: "none",
  banner: {
    js:
      "/*cc-chat-polish-start*/\n" +
      "/* Bundles highlight.js v11 (BSD-3-Clause, Copyright (c) 2006 Ivan Sagalaev and contributors).\n" +
      "   Full license text: media/third-party-licenses.txt */",
  },
  footer: { js: "/*cc-chat-polish-end*/" },
  logLevel: "info",
};

/**
 * Standalone webview for the Session History editor panel. A plain IIFE like
 * Chat Polish, but loaded from its own file via a nonce'd script tag rather
 * than appended to the official bundle.
 */
const ledgerPanelOptions = {
  entryPoints: [path.join(__dirname, "media-src", "ledger-panel.ts")],
  bundle: true,
  outfile: path.join(__dirname, "media", "ledger-panel.js"),
  format: "iife",
  platform: "browser",
  target: "chrome120",
  sourcemap: false,
  minify: production,
  legalComments: "none",
  logLevel: "info",
};

(async () => {
  try {
    const builds = [extOptions, polishOptions, ledgerPanelOptions];
    if (watch) {
      const contexts = await Promise.all(builds.map((o) => esbuild.context(o)));
      await Promise.all(contexts.map((c) => c.watch()));
      console.log("[watch] watching...");
    } else {
      await Promise.all(builds.map((o) => esbuild.build(o)));
      console.log(production ? "[build] production done" : "[build] done");
    }
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
})();
