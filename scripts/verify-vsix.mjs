// Verifies that the packaged VSIX actually contains every file the manifest
// points at. `vsce package` happily succeeds while omitting a file that a
// .vscodeignore pattern accidentally matched, which only shows up as a broken
// extension after install. Run from an extension directory after packaging.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const dir = process.cwd();
const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));

const vsix = readdirSync(dir).filter((f) => f.endsWith(".vsix"));
if (vsix.length !== 1) {
  console.error(`expected exactly one .vsix in ${dir}, found ${vsix.length}`);
  process.exit(1);
}

// -Z1 prints bare entry names, one per line.
const entries = execFileSync("unzip", ["-Z1", vsix[0]], { encoding: "utf8" })
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean);

const packaged = new Set(entries.map((e) => e.replace(/^extension\//, "")));
const packagedLower = new Set([...packaged].map((e) => e.toLowerCase()));

const required = new Set();
const add = (p) => {
  if (typeof p === "string" && p.length) required.add(p.replace(/^\.\//, ""));
};

add(manifest.main);
add(manifest.icon);
for (const theme of manifest.contributes?.themes ?? []) add(theme.path);
for (const container of manifest.contributes?.viewsContainers?.activitybar ?? []) add(container.icon);
for (const group of Object.values(manifest.contributes?.views ?? {})) {
  for (const view of group) add(view.icon);
}

// vsce renames these to lower case in the archive.
const renamed = [
  ["README.md", "readme.md"],
  ["CHANGELOG.md", "changelog.md"],
  ["LICENSE", "license.txt"],
];
for (const [source, packagedName] of renamed) {
  if (packagedLower.has(packagedName)) continue;
  console.error(`missing from VSIX: ${source} (expected as ${packagedName})`);
  process.exitCode = 1;
}

const missing = [...required].filter((p) => !packaged.has(p));
for (const p of missing) {
  console.error(`missing from VSIX: ${p} (referenced by package.json)`);
  process.exitCode = 1;
}

// A zero-byte bundle means the prepublish build did not run.
for (const p of [manifest.main]) {
  if (!p) continue;
  const size = entries.includes(`extension/${p.replace(/^\.\//, "")}`)
    ? Number(execFileSync("unzip", ["-Z", "-l", vsix[0], `extension/${p.replace(/^\.\//, "")}`], { encoding: "utf8" }).split("\n")[1].trim().split(/\s+/)[3])
    : 0;
  if (size < 200) {
    console.error(`suspicious main bundle size for ${p}: ${size} bytes`);
    process.exitCode = 1;
  }
}

if (!process.exitCode) {
  console.log(`${vsix[0]}: ${entries.length} entries, all manifest references present`);
}
