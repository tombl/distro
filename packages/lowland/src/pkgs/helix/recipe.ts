// SPDX-License-Identifier: MIT

import { type Artifact, exec, file, host, merge, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import { BUILD_ENV } from "../lib/seed.ts";
import grammar_pins from "./grammars.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

const GRAMMARS = "/usr/src/grammars";

// The directory with each grammar's parser, for those that aren't at the top.
const DIRECTORIES: Readonly<Record<string, string>> = {
  markdown: "markdown/tree-sitter-markdown",
  markdown_inline: "markdown/tree-sitter-markdown-inline",
  tsx: "typescript/tsx",
  typescript: "typescript/typescript",
};

const names = [...new Set([...Object.keys(grammar_pins), ...Object.keys(DIRECTORIES)])].sort();

// What the patch to Helix includes, to find a grammar by its name.
const LOOKUP = `{
    #[link(name = "grammars", kind = "static")]
    #[link(name = "c++", kind = "static")]
    #[link(name = "c++abi", kind = "static")]
    extern "C" {
${names.map((name) => `        fn tree_sitter_${name}() -> Grammar;\n`).join("")}    }
    Ok(match name {
${names.map((name) => `        "${name}" => Some(unsafe { tree_sitter_${name}() }),\n`).join("")}        _ => None,
    })
}
`;

/**
 * Parsers for some languages, at the commits Helix's languages.toml names.
 * It loads them with dlopen() elsewhere, so here they are part of the program.
 */
function grammars(): Artifact {
  const sources = Object.entries(grammar_pins).map(
    ([name, pin]) => [`/src/${name}`, lib.source(pin)] as const,
  );
  return exec({
    label: "helix grammars",
    root: merge(
      lib.stdenv(),
      tree({
        ...Object.fromEntries(sources),
        "/list": file(names.map((name) => `${name} ${DIRECTORIES[name] ?? name}\n`).join("")),
        "/lookup.rs": file(LOOKUP),
      }),
    ),
    env: BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      `mkdir /tmp/objects /out
while read -r name directory; do
  for source in "/src/$directory"/src/parser.c "/src/$directory"/src/scanner.c*; do
    [ -e "$source" ] || continue
    object=\${source##*/}
    echo "-I/src/$directory/src -o /tmp/objects/$name-\${object%.*}.o $source"
  done
done < /list | xargs -P "$CORES" -n 4 cc -O2 -fno-exceptions -w -c
ar rcs /out/libgrammars.a /tmp/objects/*.o
cp /lookup.rs /out/lookup.rs`,
    ],
  });
}

// The git feature shows changes beside the text and the branch's name. It
// needs old versions of gix's crates, which map files into memory.
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => {
  const cargo = lib.cargo(
    lib.source(pin, { patches: [host(new URL("./patches/wasm-unix.patch", import.meta.url))] }),
    { path: "helix-term", flags: ["--no-default-features"] },
  );
  return {
    name: "helix",
    version: pin.version,
    description: "Text editor with multiple selections and syntax highlighting",
    // Helix's own and its crates', and those of some themes and queries.
    license: [
      "MPL-2.0",
      "0BSD",
      "Apache-2.0",
      "BSD-3-Clause",
      "GFDL-1.3-or-later",
      "ISC",
      "MIT",
      "Unicode-3.0",
      "Unicode-DFS-2016",
      "Unlicense",
      "Vim",
      "Zlib",
    ].join(" AND "),
    ...cargo,
    root: merge(cargo.root, tree({ [GRAMMARS]: grammars() })),
    // The shell for commands such as :sh.
    runtimeDeps: [busybox],
    env: {
      HELIX_DEFAULT_RUNTIME: "/usr/share/helix/runtime",
      HELIX_DISABLE_AUTO_GRAMMAR_BUILD: "1",
      HELIX_GRAMMARS: `${GRAMMARS}/lookup.rs`,
      // These replace those in Helix's .cargo/config.toml, for a dynamic program.
      RUSTFLAGS: `-L ${GRAMMARS} -L /usr/lib`,
    },
    build: `
    ${cargo.build}
    mkdir -p "$out/usr/share/helix/runtime"
    cp -r runtime/queries runtime/themes runtime/tutor "$out/usr/share/helix/runtime"
  `,
  };
});
