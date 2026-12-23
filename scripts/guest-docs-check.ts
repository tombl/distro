// SPDX-License-Identifier: MIT

// Checks every relative link in a directory of Markdown, such as the guest
// documentation after guest-docs.ts has added its API reference:
//
//   node scripts/guest-docs-check.ts <directory>
//
// A link must name a file inside the directory and, with a fragment, one of
// its headings, using the ids Preview gives headings. Preview cannot follow
// absolute paths, so those fail too. External http(s) links are not fetched.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = process.argv[2];
if (!root || process.argv.length > 3) {
  console.error("usage: node scripts/guest-docs-check.ts <directory>");
  process.exit(2);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : entry.name.endsWith(".md") ? [path] : [];
  });
}

// Text outside fenced code blocks, which are blanked out.
function unfenced(text: string) {
  return text
    .split(/^(```[\s\S]*?^```)/m)
    .map((part, i) => (i % 2 ? part.replace(/[^\n]/g, " ") : part))
    .join("");
}

// The same, with inline code blanked out unless it is link text.
function prose(text: string) {
  return unfenced(text).replace(/(`+)[^`\n]*?\1/g, (span) => " ".repeat(span.length));
}

function slug(heading: string) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_ -]/gu, "")
    .replace(/ +/g, "-");
}

const anchors = new Map<string, Set<string>>();
function anchorsOf(file: string) {
  let ids = anchors.get(file);
  if (!ids) {
    ids = new Set();
    for (const [, heading] of unfenced(readFileSync(file, "utf8")).matchAll(
      /^#{1,6}\s+(.+?)\s*#*$/gm,
    )) {
      // The id comes from the heading's text, so drop link targets and markup.
      const text = heading!.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "");
      ids.add(slug(text));
    }
    anchors.set(file, ids);
  }
  return ids;
}

const base = resolve(root);
const files = walk(base);
let links = 0;
const errors: string[] = [];

for (const file of files) {
  const text = readFileSync(file, "utf8");
  // Search the original text, so link text can hold code, but only accept
  // links whose syntax prose() kept outside code.
  const kept = prose(text);
  for (const match of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (kept.slice(match.index, match.index + 2) !== "](") continue;
    const target = match[1]!;
    const line = text.slice(0, match.index).split("\n").length;
    const where = `${relative(base, file)}:${line}`;
    if (/^(?:https?|mailto):/i.test(target)) continue;
    links++;
    if (/^[a-z][a-z0-9+.-]*:|^\//i.test(target)) {
      errors.push(`${where}: ${target} is not relative`);
      continue;
    }
    const [path, fragment] = target.split("#", 2) as [string, string | undefined];
    const dest = path ? resolve(dirname(file), decodeURI(path)) : file;
    if (relative(base, dest).startsWith("..")) {
      errors.push(`${where}: ${target} leaves ${root}`);
    } else if (!existsSync(dest) || !statSync(dest).isFile()) {
      errors.push(`${where}: ${target} does not exist`);
    } else if (fragment !== undefined && dest.endsWith(".md") && !anchorsOf(dest).has(fragment)) {
      errors.push(`${where}: ${target} has no heading #${fragment}`);
    }
  }
}

for (const error of errors) console.error(error);
console.log(`guest-docs-check: ${links} links in ${files.length} files, ${errors.length} broken`);
process.exit(errors.length ? 1 : 0);
