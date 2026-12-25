// Checks the names that the library, apps/ and scripts/ declare: camelCase for
// those that users see in the .d.ts files behind package.json's exports,
// snake_case for the rest. Reads dist, so build first.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Node } from "typescript/unstable/ast";
import type { Symbol, Type } from "typescript/unstable/sync";

/** Names that others chose or use: one, or all those in a declaration. */
const foreign = new Set([
  "../../apps/bridge-site/client.js connect_bridge statusText",
  "../../apps/bridge-site/client.js serveGuest serveGuest",
  "../../apps/bridge-site/public/_bridge_sw.js acquire_port includeUncontrolled",
  "../../scripts/lint-rules Context",
  "browser/fs.test FakeDirectory",
  "browser/fs.test FakeFile",
  "bytes/index Struct toJSON",
  "platform NodeProcess",
]);

const camel_case = /^#?[a-z][a-z0-9]*[A-Z]/;
const snake_case = /^#?[a-z][a-z0-9]*_/;

const root = import.meta.dirname;
const read_json = (path: string) =>
  JSON.parse(readFileSync(new URL(import.meta.resolve(path)), "utf8"));

/** All that this check uses of typescript/unstable, which any TypeScript update may change. */
async function open_typescript() {
  const ast = await import("typescript/unstable/ast");
  const { API, SymbolFlags } = await import("typescript/unstable/sync");

  const tsconfig = `${root}/test/tsconfig.json`;
  const entrypoints = Object.values<{ types: string }>(read_json("./package.json").exports).map(
    ({ types }) => resolve(root, types),
  );
  const api = new API({ cwd: root });
  const snapshot = api.updateSnapshot({ openProjects: [tsconfig] });
  const { checker, program } = snapshot.getProject(tsconfig)!;

  const declarations = (symbols: readonly (Symbol | undefined)[]) =>
    symbols.flatMap((symbol) => {
      if (symbol && symbol.flags & SymbolFlags.Alias) {
        symbol = checker.getAliasedSymbol(symbol);
      }
      const handles = symbol?.declarations.filter(({ path }) => path.startsWith(`${root}/dist/`));
      // `import * as name` reaches only what is then used of it.
      return (handles ?? []).map((handle) => handle.resolve()!).filter((n) => !ast.isSourceFile(n));
    });

  return {
    ast,
    files: program
      .getSourceFileNames()
      .filter((path) => path.startsWith(resolve(root, "../..")))
      .filter((path) => !/\/(node_modules|dist)\//.test(path))
      .map((path) => program.getSourceFile(path)!),
    /** The declarations in dist that the entrypoints export. */
    exports: entrypoints.flatMap((path) => {
      const module = checker.getSymbolAtLocation(program.getSourceFile(path)!)!;
      return declarations(checker.getExportsOfModule(module));
    }),
    /** The declarations in dist that a node of dist refers to. */
    references: (nodes: readonly Node[]) =>
      declarations(checker.getSymbolAtLocation(nodes.filter(ast.isIdentifier))),
    /** Whether another type already names this member of an object or a class. */
    implements_member({ parent }: Node, name: string) {
      const types: (Type | undefined)[] = [];
      if (ast.isObjectLiteralExpression(parent)) {
        const type = checker.getContextualType(parent);
        types.push(...(type?.isUnionType() ? type.getTypes() : [type]));
      } else if (ast.isClassDeclaration(parent) || ast.isClassExpression(parent)) {
        const bases = parent.heritageClauses?.flatMap((clause) => [...clause.types]) ?? [];
        types.push(...checker.getTypeAtLocation(bases));
      }
      return types.some((type) => type && checker.getPropertyOfType(type, name));
    },
    close: () => api.close(),
  };
}

async function check() {
  const { ast, files, exports, references, implements_member, close } = await open_typescript();
  if (!files.length || !exports.length) throw new Error("found no names to check");

  function* walk(node: Node): Generator<Node> {
    yield node;
    const children: Node[] = [];
    node.forEachChild((child) => void children.push(child));
    for (const child of children) yield* walk(child);
  }

  const name_of = (node: Node) => (node as { name?: { text?: string } }).name?.text;

  function top_level(node: Node): Node {
    while (!ast.isSourceFile(node.parent)) node = node.parent;
    return node;
  }

  /** Names a top-level declaration the same way in a source file and in its .d.ts file. */
  function path_of(top: Node): string {
    const file = relative(root, top.getSourceFile().fileName).replace(/^(src|dist)\//, "");
    const named = ast.isVariableStatement(top) ? top.declarationList.declarations[0]! : top;
    return `${file.replace(/(\.d)?\.ts$/, "")} ${name_of(named)}`;
  }

  /** Every name in the .d.ts files that users can reach. */
  const visible = new Set<string>();
  /** Those in a declaration that an entrypoint exports. */
  const exported = new Set<string>();

  const reached = new Set(exports.map(top_level));
  const export_count = reached.size;
  let index = 0;
  // A set's iterator also visits what is added on the way.
  for (const top of reached) {
    const names = index++ < export_count ? [visible, exported] : [visible];
    const nodes = [...walk(top)];
    for (const node of nodes) {
      if (ast.isParameterDeclaration(node)) continue;
      for (const set of names) set.add(`${path_of(top)} ${name_of(node)}`);
    }
    for (const node of references(nodes)) reached.add(top_level(node));
  }

  function problem(node: Node, name: string): string | undefined {
    if (ast.isPropertyAccessExpression(node)) return;
    if (ast.isImportSpecifier(node) || ast.isExportSpecifier(node)) {
      const from = node.propertyName?.text;
      if (!from || from === "default" || camel_case.test(from) === camel_case.test(name)) return;
      if (!camel_case.test(name) && !snake_case.test(name)) return;
      return `Use one name for "${from}" and "${name}".`;
    }
    // `{ timeoutMs }` only repeats a property's name.
    if (ast.isBindingElement(node) && ast.isObjectBindingPattern(node.parent)) {
      if (!node.propertyName && !node.dotDotDotToken) return;
    }
    // The parameters of a type are not checked.
    const is_parameter = ast.isParameterDeclaration(node);
    if (is_parameter && !("body" in node.parent && node.parent.body)) return;

    const top = path_of(top_level(node));
    const path = `${top} ${name}`;
    if (snake_case.test(name)) {
      if (is_parameter || !exported.has(path)) return;
      return `Use camelCase for "${name}", which is public.`;
    }
    if (!camel_case.test(name) || foreign.has(top) || foreign.has(path)) return;
    if (!is_parameter && visible.has(path)) return;
    if (implements_member(node, name)) return;
    return `Use snake_case for "${name}", which is not public.`;
  }

  for (const file of files) {
    for (const node of walk(file)) {
      const name = name_of(node);
      const message = name && problem(node, name);
      if (!message) continue;
      const line = file.text.slice(0, node.getStart(file)).split("\n").length;
      console.error(`${relative(root, file.fileName)}:${line}: ${message}`);
      process.exitCode = 1;
    }
  }
  close();
}

try {
  await check();
} catch (cause) {
  const { version } = read_json("typescript/package.json");
  const hint = `If TypeScript ${version} changed typescript/unstable, fix open_typescript() in names.ts.`;
  throw new Error(`Could not check the names. ${hint}`, { cause });
}
