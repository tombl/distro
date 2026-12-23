// SPDX-License-Identifier: MIT

// Writes the Markdown API reference for the `lowland` package into
// `<output>/reference/`, from the JSDoc in packages/lowland/src. The guest
// reads it in Preview at /usr/share/doc/lowland/reference/README.md.
//
//   node scripts/guest-docs.ts <output-directory>
//
// Every exported symbol gets one section on the page of the most specific
// entry point that exports it. Code spans in the prose that name an exported
// symbol become relative links, so run guest-docs-check.ts on the output.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { API, ModuleKind } from "typescript/sync";
import { ScriptTarget, SyntaxKind } from "typescript/ast";

interface Entry {
  specifier: string;
  file: string;
  page: string;
  summary: string;
}

// Ordered from most to least specific: a symbol's home is the first entry
// point that exports it, and `lowland` itself mostly re-exports.
const ENTRIES: Entry[] = [
  {
    specifier: "lowland/machine",
    file: "machine/index.ts",
    page: "machine.md",
    summary: "The kernel, its workers, and virtio for writing your own devices.",
  },
  {
    specifier: "lowland/devices",
    file: "devices/index.ts",
    page: "devices.md",
    summary: "Disks, consoles, networks, shared filesystems, vsock and entropy.",
  },
  {
    specifier: "lowland/network",
    file: "network/index.ts",
    page: "network.md",
    summary: "Ethernet switches, IPv4 hosts, DHCP, DNS and HTTP adapters.",
  },
  {
    specifier: "lowland/guest",
    file: "guest/index.ts",
    page: "guest.md",
    summary: "The guest agent: processes, files and mounts inside a running machine.",
  },
  {
    specifier: "lowland/image",
    file: "image/index.ts",
    page: "image.md",
    summary: "The bundled root image and helpers for using your own.",
  },
  {
    specifier: "lowland/image/build",
    file: "image/build.ts",
    page: "image-build.md",
    summary: "Build EROFS or ext4 images from apk packages and host files.",
  },
  {
    specifier: "lowland/node",
    file: "node/index.ts",
    page: "node.md",
    summary: "Node.js storage and networking: host directories, files and sockets.",
  },
  {
    specifier: "lowland/browser",
    file: "browser/index.ts",
    page: "browser.md",
    summary: "Browser storage: the origin private file system and file handles.",
  },
  {
    specifier: "lowland",
    file: "index.ts",
    page: "lowland.md",
    summary: "Re-exports of the machine, device and guest APIs.",
  },
];

const output = process.argv[2];
if (!output || process.argv.length > 3) {
  console.error("usage: node scripts/guest-docs.ts <output-directory>");
  process.exit(2);
}

const src = fileURLToPath(new URL("../packages/lowland/src/", import.meta.url));

// A synthetic program needs neither the repository's tsconfig chain nor
// @types/node: only syntax and JSDoc matter here.
const api = new API({ cwd: src });
const snapshot = api.createSnapshot({
  createPrograms: [
    {
      rootFiles: ENTRIES.map((entry) => join(src, entry.file)),
      compilerOptions: {
        target: ScriptTarget.ESNext,
        module: ModuleKind.NodeNext,
        lib: ["esnext", "dom"],
        types: [],
        noEmit: true,
        allowImportingTsExtensions: true,
        skipLibCheck: true,
      },
    },
  ],
});
const project = snapshot.getProject(snapshot.operation.createdPrograms[0].id);
if (!project) throw new Error("guest-docs: TypeScript did not create the program");
const { checker, program } = project;

type Sym = ReturnType<typeof checker.getAliasedSymbol>;
type Handle = Sym["declarations"][number];
type Decl = NonNullable<ReturnType<Handle["resolve"]>> & { path: string };

function resolve(handle: Handle): Decl | undefined {
  const node = handle.resolve(project);
  return node && Object.assign(node, { path: handle.path as string });
}

const ALIAS = 2097152; // SymbolFlags.Alias

interface Doc {
  name: string;
  heading: string;
  kind: string;
  signature: string;
  doc: string;
  tags: { name: string; text: string }[];
  members: Doc[];
}

interface Page extends Entry {
  docs: Doc[];
  reexports: string[];
}

function slug(heading: string) {
  // Matches Preview's heading ids, which also agree with GitHub's.
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_ -]/gu, "")
    .replace(/ +/g, "-");
}

function declarationText(decl: Decl) {
  const file = program.getSourceFile(decl.path);
  if (!file) return "";
  const node = decl as unknown as { pos: number; end: number; body?: { pos: number } };
  let end = node.end;
  // Functions, methods and accessors keep their signature only.
  if (node.body && node.body.pos > node.pos && decl.kind !== SyntaxKind.ModuleDeclaration) {
    end = node.body.pos;
  }
  let text = file.text.slice(node.pos, end);
  // Drop leading trivia: blank lines and comments, including the JSDoc.
  text = text.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, "");
  text = text.replace(/^export\s+(?:declare\s+)?/, "").replace(/\s+$/, "");
  if (node.body && end !== node.end) text = text.replace(/\s*\{?$/, "") + ";";
  return dedent(text);
}

function dedent(text: string) {
  const lines = text.split("\n");
  const indents = lines
    .slice(1)
    .filter((l) => l.trim())
    .map((l) => l.match(/^ */)![0].length);
  const cut = Math.min(...indents, Infinity);
  if (!Number.isFinite(cut) || cut === 0) return text;
  return [lines[0], ...lines.slice(1).map((l) => l.slice(cut))].join("\n");
}

// The API normalises JSDoc whitespace, which flattens indented examples, so
// read the comment from the source instead.
function jsdoc(sym: Sym) {
  for (const handle of sym.declarations) {
    const decl = resolve(handle);
    const file = decl && program.getSourceFile(decl.path);
    if (!decl || !file) continue;
    const node = decl as unknown as { pos: number; end: number };
    const trivia = file.text
      .slice(node.pos, node.end)
      .match(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/)![0];
    const comments = [...trivia.matchAll(/\/\*\*([\s\S]*?)\*\//g)];
    const last = comments.at(-1);
    if (!last) continue;
    const lines = last[1]!
      .split("\n")
      .map((line, i) => (i ? line.replace(/^\s*\* ?/, "") : line.trimStart()).replace(/^\s+$/, ""));
    const doc: string[] = [];
    const tags: { name: string; text: string }[] = [];
    let fenced = false;
    for (const line of lines) {
      const tag = !fenced && line.match(/^@(\w+)\s?(.*)$/);
      if (line.trimStart().startsWith("```")) fenced = !fenced;
      if (tag) tags.push({ name: tag[1]!, text: tag[2]! });
      else if (tags.length) tags.at(-1)!.text += "\n" + line;
      else doc.push(line);
    }
    return { doc: doc.join("\n").trim(), tags: tags.map((t) => ({ ...t, text: t.text.trim() })) };
  }
  return { doc: "", tags: [] };
}

// Class and interface bodies are documented member by member, so their
// signature is just the head line.
function headOf(decl: Decl) {
  const text = declarationText(decl);
  const brace = text.indexOf("{");
  return (brace < 0 ? text : text.slice(0, brace).trimEnd()) + " { … }";
}

function isHidden(sym: Sym, special = false) {
  if (sym.name.startsWith("#") || (!special && sym.name.startsWith("__"))) return true;
  if (jsdoc(sym).tags.some((tag) => tag.name === "internal")) return true;
  return sym.declarations.some((handle) => {
    const decl = resolve(handle);
    if (!decl) return false;
    const text = declarationText(decl);
    return /^(?:private|protected)\b/.test(text);
  });
}

function tagsOf(sym: Sym) {
  return jsdoc(sym).tags.filter((tag) => tag.name !== "internal");
}

const CONTAINERS = new Set<number>([SyntaxKind.InterfaceDeclaration, SyntaxKind.ClassDeclaration]);
const CALLABLE = new Set<number>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.MethodSignature,
]);

function describe(sym: Sym, owner?: string): Doc {
  const decls = sym.declarations.map(resolve).filter((d): d is Decl => !!d);
  const container = decls.find((d) => CONTAINERS.has(d.kind));
  const callable = decls.some((d) => CALLABLE.has(d.kind));
  const signature = container
    ? headOf(container)
    : decls
        .map(declarationText)
        .filter((text, i, all) => text && all.indexOf(text) === i)
        .join("\n");
  const label = (owner ? `${owner}.` : "") + sym.name + (callable ? "()" : "");
  const members: Doc[] = [];
  if (container) {
    const prefix = sym.name;
    const seen = new Set<string>();
    for (const member of [...sym.getMembers().values(), ...sym.getExports().values()]) {
      if (seen.has(member.name) || member.name === "__constructor" || isHidden(member)) continue;
      seen.add(member.name);
      members.push(describe(member, prefix));
    }
    const ctor = sym.getMembers().get("__constructor" as never);
    if (ctor && !isHidden(ctor, true))
      members.unshift({ ...describe(ctor), heading: `new ${sym.name}()` });
  }
  const kind =
    container?.kind === SyntaxKind.ClassDeclaration
      ? "class"
      : container
        ? "interface"
        : decls.some((d) => d.kind === SyntaxKind.TypeAliasDeclaration)
          ? "type"
          : "";
  return {
    name: sym.name,
    heading: label,
    kind,
    signature,
    doc: jsdoc(sym).doc,
    tags: tagsOf(sym),
    members,
  };
}

// An `@internal` comment on an `export { … }` hides the names in it, as it does
// from the package's published types.
function isInternalExport(sym: Sym) {
  return sym.declarations.some((handle) => {
    let node: { kind: number; pos: number; parent?: unknown } | undefined = resolve(handle);
    while (node && node.kind !== SyntaxKind.ExportDeclaration) node = node.parent as typeof node;
    if (!node) return false;
    const { text } = program.getSourceFile(resolve(handle)!.path)!;
    return text.slice(node.pos, text.indexOf("export", node.pos)).includes("@internal");
  });
}

const pages: Page[] = [];
// Exported name → page and heading of its section.
const homes = new Map<string, { page: string; heading: string }>();

for (const entry of ENTRIES) {
  const file = program.getSourceFile(join(src, entry.file));
  const module = file && checker.getSymbolAtLocation(file as never);
  if (!module) throw new Error(`guest-docs: no module for ${entry.file}`);
  const page: Page = { ...entry, docs: [], reexports: [] };
  const exported = checker
    .getExportsOfModule(module)
    .filter((sym) => !isInternalExport(sym))
    .map((sym) => [sym.name, sym.flags & ALIAS ? checker.getAliasedSymbol(sym) : sym] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [name, target] of exported) {
    if (isHidden(target)) continue;
    if (homes.has(name)) {
      page.reexports.push(name);
      continue;
    }
    const doc = describe(target);
    doc.name = name;
    page.docs.push(doc);
  }
  // `blockDevice()` and `BlockDevice` would share an id, so name the type's kind.
  const slugs = page.docs.map((doc) => slug(doc.heading));
  for (const [i, doc] of page.docs.entries()) {
    if (doc.kind && slugs.indexOf(slugs[i]!) !== slugs.lastIndexOf(slugs[i]!)) {
      doc.heading = `${doc.kind} ${doc.heading}`;
    }
    homes.set(doc.name, { page: entry.page, heading: doc.heading });
    for (const member of doc.members)
      homes.set(member.heading, { page: entry.page, heading: member.heading });
  }
  pages.push(page);
}

api.close();

function linkFor(name: string, from: string) {
  const home = homes.get(name) ?? homes.get(name.replace(/\(\)$/, ""));
  if (!home) return undefined;
  return (home.page === from ? "" : home.page) + "#" + slug(home.heading);
}

// Turns `{@link X}` and code spans that name an exported symbol into links,
// leaving fenced code alone.
function prose(text: string, from: string) {
  return text
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => {
      if (i % 2) return part;
      return part
        .replace(/\{@link\s+([^}\s|]+)(?:[\s|]+([^}]*))?\}/g, (_, target, label) => {
          const href = linkFor(target, from);
          const shown = label?.trim() || `\`${target}\``;
          return href ? `[${shown}](${href})` : shown;
        })
        .replace(/(?<!\[)`([A-Za-z_$][\w$.]*(?:\(\))?)`(?!\])/g, (span, name) => {
          const href = linkFor(name, from);
          return href ? `[${span}](${href})` : span;
        });
    })
    .join("");
}

function renderTags(tags: Doc["tags"], from: string) {
  const out: string[] = [];
  const params = tags.filter((t) => t.name === "param");
  if (params.length) {
    out.push("**Parameters**", "");
    for (const p of params) {
      const [, name, rest] = p.text.match(/^(\S+)\s*(?:-\s*)?([\s\S]*)$/) ?? [, p.text, ""];
      out.push(`- \`${name}\`${rest ? ": " + prose(rest.trim(), from) : ""}`);
    }
    out.push("");
  }
  for (const tag of tags) {
    if (tag.name === "param") continue;
    if (tag.name === "example") {
      const text = tag.text.trim();
      const fence = text.indexOf("```");
      const caption = fence > 0 ? text.slice(0, fence).trim().replace(/\s+/g, " ") : "";
      const code = fence < 0 ? "```ts\n" + text + "\n```" : text.slice(fence);
      out.push(`**Example**${caption ? " · " + caption : ""}`, "", code, "");
    } else if (tag.name === "returns" || tag.name === "return") {
      out.push(`**Returns** ${prose(tag.text.trim(), from)}`, "");
    } else if (tag.name === "throws") {
      out.push(`**Throws** ${prose(tag.text.trim(), from)}`, "");
    } else if (tag.name === "deprecated") {
      out.push(`> **Deprecated.** ${prose(tag.text.trim(), from)}`, "");
    } else if (tag.name === "see") {
      out.push(`**See** ${prose(tag.text.trim(), from)}`, "");
    } else if (tag.name === "default" || tag.name === "defaultValue") {
      out.push(`**Default** \`${tag.text.trim()}\``, "");
    }
  }
  return out;
}

function renderDoc(doc: Doc, level: number, from: string) {
  const out = [`${"#".repeat(level)} ${doc.heading}`, ""];
  if (doc.signature) out.push("```ts", doc.signature, "```", "");
  if (doc.doc.trim()) out.push(prose(doc.doc.trim(), from), "");
  out.push(...renderTags(doc.tags, from));
  for (const member of doc.members) out.push(...renderDoc(member, level + 1, from));
  return out;
}

const dir = join(output, "reference");
mkdirSync(dir, { recursive: true });

const NOTE = "<!-- Generated by scripts/guest-docs.ts from the JSDoc in packages/lowland/src. -->";

for (const page of pages) {
  const out = [NOTE, "", `# ${page.specifier}`, "", prose(page.summary, page.page), ""];
  out.push("```ts", `import { … } from "${page.specifier}";`, "```", "");
  out.push(`[API reference](README.md) · [Recipes](../recipes/README.md)`, "");
  if (page.docs.length) {
    out.push("## Contents", "");
    for (const doc of page.docs) {
      const first = doc.doc
        .trim()
        .split(/\n\s*\n/)[0]!
        .replace(/\s+/g, " ");
      const sentence = first.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? first;
      out.push(
        `- [\`${doc.heading}\`](#${slug(doc.heading)})${sentence ? " · " + prose(sentence, page.page) : ""}`,
      );
    }
    out.push("");
  }
  if (page.reexports.length) {
    out.push("## Also exported", "");
    out.push(
      page.reexports.map((name) => `[\`${name}\`](${linkFor(name, page.page)})`).join(" · "),
      "",
    );
  }
  for (const doc of page.docs) out.push(...renderDoc(doc, 2, page.page));
  writeFileSync(join(dir, page.page), out.join("\n").replace(/\n{3,}/g, "\n\n"));
}

const index = [
  NOTE,
  "",
  "# API reference",
  "",
  "Generated from the source of the `lowland` package. Use",
  "[`bootMachine()`](" + linkFor("bootMachine", "README.md") + ") to start a kernel.",
  "",
  "`lowland/build`, `lowland/pkgs` and `lowland/erofs` are not listed here. See",
  "[Package recipes](../recipes/packages.md) and the types in the npm package.",
  "",
  "[Documentation home](../README.md) · [Recipes](../recipes/README.md)",
  "",
  "| Import | Contains |",
  "| --- | --- |",
  ...[...pages]
    .sort((a, b) => a.specifier.localeCompare(b.specifier))
    .map((page) => `| [\`${page.specifier}\`](${page.page}) | ${page.summary} |`),
  "",
  "## Index",
  "",
  [...homes.entries()]
    .filter(([name]) => !name.includes("."))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, home]) => `[\`${home.heading}\`](${home.page}#${slug(home.heading)})`)
    .join(" · "),
  "",
];
writeFileSync(join(dir, "README.md"), index.join("\n"));
console.log(`guest-docs: wrote ${pages.length + 1} pages to ${dir}`);
