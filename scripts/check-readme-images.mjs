// Checks Markdown documentation across the repository:
// 1. Every image reference in a README — relative (`docs/images/x.png`) or an
//    absolute raw.githubusercontent.com URL — resolves to a file in the working
//    tree. A private repository answers raw.githubusercontent.com with 404 for
//    anonymous readers, so README images are linked relatively and vsce's
//    --baseImagesUrl rewrites them to raw URLs for Marketplace/VSIX readers.
// 2. Every relative Markdown link across all docs resolves to a real path.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const PREFIX = "https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/";

/** Every Markdown file in the repository (skipping dependencies and build outputs). */
function markdownFiles(dir) {
  const out = [];
  const names = readdirSync(dir, { withFileTypes: true });
  for (const entry of names) {
    if (entry.isDirectory()) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === ".git" ||
        entry.name === "plans" ||
        entry.name === ".claude" ||
        entry.name === ".vsix-archive"
      ) {
        continue;
      }
      out.push(...markdownFiles(path.join(dir, entry.name)));
    } else if (entry.name.endsWith(".md")) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

let imageFailures = 0;
let imagesChecked = 0;
let linkFailures = 0;
let linksChecked = 0;

for (const file of markdownFiles(root)) {
  const raw = readFileSync(file, "utf8");
  const isReadme = /^README(\.zh-CN)?\.md$/.test(path.basename(file));

  if (isReadme) {
    const urls = [...raw.matchAll(/!\[[^\]]*\]\((https:\/\/raw\.githubusercontent\.com\/[^)\s]+)\)/g)];
    for (const [, url] of urls) {
      imagesChecked++;
      if (!url.startsWith(PREFIX)) {
        console.error(`${path.relative(root, file)}: image points outside this repository: ${url}`);
        imageFailures++;
        continue;
      }
      const target = decodeURIComponent(url.slice(PREFIX.length).split("?")[0]);
      if (!existsSync(path.join(root, target))) {
        console.error(`${path.relative(root, file)}: missing image file ${target}`);
        imageFailures++;
      }
    }

    // Relative image references: GitHub renders them for every reader (private
    // or public), which absolute raw URLs cannot do while the repository is
    // private.
    for (const [, targetRaw] of raw.matchAll(/!\[[^\]]*\]\((?!https?:)([^)\s]+)\)/g)) {
      imagesChecked++;
      const clean = targetRaw.split("#")[0].split("?")[0];
      if (!existsSync(path.resolve(path.dirname(file), decodeURIComponent(clean)))) {
        console.error(`${path.relative(root, file)}: missing image file ${clean}`);
        imageFailures++;
      }
    }
  }

  // Strip fenced code blocks before checking relative Markdown links.
  const stripped = raw.replace(/```[\s\S]*?```/g, "");
  for (const [, targetRaw] of stripped.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (/^(https?:|mailto:|#|vscode:)/.test(targetRaw)) continue;
    const clean = targetRaw.split("#")[0].split("?")[0];
    if (!clean) continue;
    linksChecked++;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(clean));
    if (!existsSync(resolved)) {
      console.error(`${path.relative(root, file)}: broken relative link ${targetRaw}`);
      linkFailures++;
    }
  }
}

if (imageFailures || linkFailures) {
  console.error(
    `${imageFailures} broken image reference(s) (of ${imagesChecked}), ` +
      `${linkFailures} broken relative link(s) (of ${linksChecked})`,
  );
  process.exit(1);
}
console.log(`${imagesChecked} image reference(s) and ${linksChecked} relative link(s) resolve`);
