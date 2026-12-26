// SPDX-License-Identifier: MIT

import {
  type Artifact,
  derive,
  exec,
  fetch,
  file,
  integrity,
  merge,
  select,
  tree,
} from "../../build/value.ts";
import gnu_patch from "../patch/recipe.ts";
import { type Crate, crate_patches, for_web, ported, PORTS } from "../rust/crates.ts";
import { BUILD_ENV, seeds, shell } from "./seed.ts";
import { stdenv } from "./stdenv.ts";

const CRATES = "/usr/src/crates";
const LOCK = "/usr/src/Cargo.lock";

// Cargo reads this in every project, as it is in a directory above.
const SETTINGS = `[env]
# The cc crate asks for it before it compiles C for this platform.
WASM_MUSL_SYSROOT = "/usr"
# SQLite's write-ahead log needs shared mappings of a file.
LIBSQLITE3_FLAGS = "-DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0"

# A panic ends the program here, so each test runs in a process of its own.
[unstable]
panic-abort-tests = true

[profile.dev]
panic = "abort"

# The standard library has no LLVM bitcode to optimize across.
[profile.release]
panic = "abort"
lto = false
`;

const VENDORED = `
[net]
offline = true

[source.crates-io]
replace-with = "vendored"

[source.vendored]
directory = "${CRATES}"
`;

const CONFIG = "/.cargo/config.toml";

/**
 * {@link stdenv} with rustc and cargo, for writing Rust programs in a machine.
 * One that also has `caCertificates()` can download crates. Cargo changes the
 * crates that don't work here yet as it unpacks them.
 */
export function rustenv(): Artifact {
  return merge(
    stdenv(),
    seeds.rust,
    tree({ [CONFIG]: file(SETTINGS), "/usr/share/cargo/ports": ports() }),
  );
}

/** The crates a Cargo.lock names, which cargo itself writes in this form. */
export function locked_crates(lock: string): Crate[] {
  const crates: Crate[] = [];
  for (const block of lock.split(/^\[\[package\]\]$/m).slice(1)) {
    const field = (key: string) => new RegExp(`^${key} = "([^"]*)"$`, "m").exec(block)?.[1];
    const [name, version, from, checksum] = ["name", "version", "source", "checksum"].map(field);
    // The program's own packages have no source.
    if (from === undefined) continue;
    if (!name || !version) throw new Error(`Cargo.lock has a package without a name or version`);
    if (from !== "registry+https://github.com/rust-lang/crates.io-index" || !checksum)
      throw new Error(`${name} ${version} in Cargo.lock comes from ${from}, not crates.io`);
    crates.push({ name, version, checksum });
  }
  return crates;
}

/**
 * A Cargo.lock with the crates that have no port moved to the nearest
 * compatible version that has one, see {@link ported}. A crate's dependencies
 * stay those of its old version, which `cargo update --workspace` corrects.
 */
export function port_lock(lock: string): string {
  let text = lock.replaceAll("\r\n", "\n");
  for (const crate of locked_crates(text)) {
    const { name, version, checksum } = ported(crate);
    if (version === crate.version) continue;
    text = text
      .replace(
        `name = "${name}"\nversion = "${crate.version}"`,
        `name = "${name}"\nversion = "${version}"`,
      )
      .replace(crate.checksum, checksum)
      .replaceAll(` "${name} ${crate.version}"`, ` "${name} ${version}"`);
  }
  return text;
}

// Each archive has one directory, named after the crate. Cargo reads the
// manifest of every crate in Cargo.lock, but only compiles those for this
// platform. The bindings to Windows are most of the files otherwise. The files
// that change are listed in /tmp/changed.
const UNPACK = `
mkdir /tmp/crates /tmp/changed
cd /tmp/crates
while read -r crate name version checksum web; do
  case "$name" in
    windows | windows[-_]* | winapi | winapi-*-windows-*)
      tar -xzf "/crates/$crate" "$crate/Cargo.toml"
      mkdir "$crate/src"
      echo 'compile_error!("this crate is only for Windows");' > "$crate/src/lib.rs"
      continue
      ;;
  esac
  tar -xzf "/crates/$crate"
  if [ "$web" ]; then
    gate='target_(family|arch) *= *(\\\\?")wasm(32|64)?(\\\\?")'
    find "$crate" \\( -name '*.rs' -o -name Cargo.toml \\) \\
      -exec busybox grep -lE "$gate" {} + > "/tmp/changed/$crate" || true
    while read -r file; do
      busybox sed -i -E "s/$gate/target_os = \\2unknown\\4/g" "$file"
    done < "/tmp/changed/$crate"
  fi
  for patch in "/patches/$crate"/*; do
    [ -e "$patch" ] || continue
    while read -r mark file rest; do
      if [ "$mark" = +++ ]; then echo "$crate/\${file#*/}"; fi
    done < "$patch" >> "/tmp/changed/$crate"
    echo "$crate: \${patch##*/}"
    patch -p1 --no-backup-if-mismatch -d "$crate" < "$patch"
  done
done < /list
`;

/** Unpacks crates in /tmp/crates, with their patches, and then runs a script there. */
function unpack_crates(label: string, crates: readonly Crate[], script: string): Artifact {
  const files: Record<string, Artifact> = {};
  let list = "";
  for (const crate of crates) {
    const { name, version, checksum } = crate;
    const id = `${name}-${version}`;
    const url = `https://static.crates.io/crates/${name}/${id}.crate`;
    files[`/crates/${id}`] = fetch(url, integrity(checksum));
    for (const [i, patch] of crate_patches(crate).entries()) files[`/patches/${id}/${i}`] = patch;
    list += `${id} ${name} ${version} ${checksum}${for_web(crate) ? " web" : ""}\n`;
  }
  return exec({
    label,
    root: tree({ ...files, "/": merge(shell, gnu_patch()), "/list": file(list) }),
    env: BUILD_ENV,
    argv: ["sh", "-ec", UNPACK + script],
  });
}

/**
 * The crates in a Cargo.lock, as cargo's vendored sources. Cargo compares the
 * checksum of each archive to Cargo.lock's. Nobody edits the files here.
 */
const vendor = (lock: string) =>
  unpack_crates(
    "crates",
    locked_crates(lock),
    `
while read -r crate name version checksum web; do
  printf '{"files":{},"package":"%s"}' "$checksum" > "$crate/.cargo-checksum.json"
done < /list
mv /tmp/crates /out
`,
  );

/** The files the patches change, where the guest's cargo looks for them. */
const ports = () =>
  unpack_crates(
    "crate ports",
    PORTS,
    `
while read -r crate name version rest; do
  mkdir -p "/out/$name/$version"
  while read -r file; do
    to="/out/$name/$version/\${file#*/}"
    mkdir -p "\${to%/*}"
    cp "$file" "$to"
  done < "/tmp/changed/$crate"
done < /list
`,
  );

export interface CargoOptions {
  /** The directory of the package to install, in a workspace. Defaults to the source's own. */
  readonly path?: string;
  /** More arguments for `cargo install`, such as `["--features", "full"]`. */
  readonly flags?: readonly string[];
}

// Crash traces need the names of functions, which many programs leave out.
// Debug information, which some leave in, can be most of a program.
const PROFILE = "--config profile.release.debug=false --config profile.release.strip=false";

// Shows which crates moved. Cargo then corrects the dependencies of those, and of
// the program if a patch changed them.
const UPDATE = `diff -U1 Cargo.lock ${LOCK} | grep '^[+ -][nv]' || true
cp ${LOCK} Cargo.lock
cargo update --workspace --offline
`;

const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/**
 * A recipe's `src`, `root` and `build` for a Rust program:
 *
 * ```ts
 * lib.pkg(() => ({ name: "app", version: "1.0.0", ...lib.cargo(lib.source(pin)) }));
 * ```
 *
 * The source's own Cargo.lock names every crate and its hash. They are
 * downloaded from crates.io, and those this platform needs changes to are
 * patched. The build is `cargo install`, without a network. Programs keep
 * the names of their functions, but no debug information.
 *
 * The program contains the crates it uses, so its `license` covers theirs.
 * Most offer a choice: `(MIT OR Apache-2.0) AND MIT` is `MIT`.
 */
export function cargo(src: Artifact, options: CargoOptions = {}) {
  const { path = ".", flags = [] } = options;
  const args = ["--path", path, ...flags].map(quote).join(" ");
  return {
    src,
    root: merge(
      stdenv(),
      seeds.rust,
      tree({
        [CONFIG]: file(SETTINGS + VENDORED),
        [LOCK]: derive(select(src, "/Cargo.lock"), (lock) => file(port_lock(lock))),
        [CRATES]: derive(select(src, "/Cargo.lock"), (lock) => vendor(port_lock(lock))),
      }),
    ),
    build: `${UPDATE}cargo install ${PROFILE} --locked --no-track --root "$out/usr" ${args}\n`,
  };
}
