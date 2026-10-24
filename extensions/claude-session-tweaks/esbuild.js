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
 * Browser bundle appended verbatim to the official Claude Code webview's
 * index.js. Stays a self-contained IIFE with no dependencies — the injected
 * code must not pull in anything the webview's CSP (default-src 'none') would
 * block. The banner/footer comments are the segment markers the patcher uses
 * for presence checks and clean removal.
 */
const tweaksOptions = {
  entryPoints: [path.join(__dirname, "media-src", "session-tweaks.ts")],
  bundle: true,
  outfile: path.join(__dirname, "media", "session-tweaks.js"),
  format: "iife",
  platform: "browser",
  target: "chrome120",
  sourcemap: false,
  minify: production,
  legalComments: "none",
  banner: { js: "/*cc-session-tweaks-start*/" },
  footer: { js: "/*cc-session-tweaks-end*/" },
  logLevel: "info",
};

(async () => {
  try {
    const builds = [extOptions, tweaksOptions];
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
