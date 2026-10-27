const esbuild = require("esbuild");
const path = require("path");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const options = {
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

(async () => {
  try {
    if (watch) {
      const ctx = await esbuild.context(options);
      await ctx.watch();
      console.log("[watch] watching for changes...");
    } else {
      await esbuild.build(options);
      console.log(production ? "[build] production build done" : "[build] done");
    }
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
})();
