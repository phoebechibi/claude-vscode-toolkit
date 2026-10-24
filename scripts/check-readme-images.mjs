// READMEs reference screenshots by absolute raw.githubusercontent.com URL,
// because vsce rewrites relative image links into blob URLs that browsers
// render as a web page instead of an image. The cost of that choice is that a
// typo or a moved file produces a broken image on the Marketplace listing,
// which nothing else in CI would catch. This script resolves every such URL
// back to a path in the working tree and fails when the file is missing.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const PREFIX = "https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/";

/** Every README we publish or show on GitHub. */
function readmes(dir) {
  const out = [];
  const names = readdirSync(dir, { withFileTypes: true });
  for (const entry of names) {
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
      out.push(...readmes(path.join(dir, entry.name)));
    } else if (/^README(\.zh-CN)?\.md$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

let failures = 0;
let checked = 0;

for (const file of readmes(root)) {
  const text = readFileSync(file, "utf8");
  const urls = [...text.matchAll(/!\[[^\]]*\]\((https:\/\/raw\.githubusercontent\.com\/[^)\s]+)\)/g)];
  for (const [, url] of urls) {
    checked++;
    if (!url.startsWith(PREFIX)) {
      console.error(`${path.relative(root, file)}: image points outside this repository: ${url}`);
      failures++;
      continue;
    }
    const target = decodeURIComponent(url.slice(PREFIX.length).split("?")[0]);
    if (!existsSync(path.join(root, target))) {
      console.error(`${path.relative(root, file)}: missing image file ${target}`);
      failures++;
    }
  }
}

if (failures) {
  console.error(`${failures} broken image reference(s) out of ${checked}`);
  process.exit(1);
}
console.log(`${checked} image references resolve`);
