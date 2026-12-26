// SPDX-License-Identifier: MIT

import { type Artifact, exec, fetch, file, merge, select, tree } from "../../build/value.ts";
import { type GoModule, go_port } from "../go/ports.ts";
import gnu_patch from "../patch/recipe.ts";
import { BUILD_ENV, seed, seeds } from "./seed.ts";

const PROXY = "/usr/share/go/proxy";
const PORTS = "/usr/share/go/ports";
const CACHE = "/usr/share/go/cache";
const MODULES = "/usr/share/go/modules";

const GO_ENV = {
  GOCACHE: CACHE,
  GOENV: "off",
  GOTOOLCHAIN: "local",
  // Without -trimpath, a program would hold the paths of the build.
  GOFLAGS: "-trimpath -mod=readonly -buildvcs=false",
  CGO_ENABLED: "0",
  // Compilers to run at once, and the threads of each. With one for each of the
  // machine's four processors, building the standard library needs over 4 GiB.
  GOMAXPROCS: "2",
};

/**
 * Hashes of a program's modules by `path@version`, as `scripts/go-modules.ts`
 * writes them. go.sum has hashes too, but of what is in an archive.
 */
export type GoModules = Readonly<Record<string, string>>;

function parse(modules: GoModules): GoModule[] {
  return Object.entries(modules).map(([id, integrity]) => {
    const at = id.lastIndexOf("@");
    if (at < 1) throw new TypeError(`${id} is not the path@version of a Go module`);
    return { path: id.slice(0, at), version: id.slice(at + 1), integrity };
  });
}

// Module proxies and caches write A as !a, for systems that ignore case.
const escape = (name: string) => name.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);

function archive({ path, version, integrity }: GoModule): Artifact {
  return fetch(`https://proxy.golang.org/${escape(path)}/@v/${escape(version)}.zip`, integrity);
}

// A proxy serves each go.mod beside its archive. Modules from before there
// were any get one with their name. It also names each version in a .info.
//
// $GOMODPORTS is a feature of our Go. After it has checked a module against
// go.sum, it builds the port that was made from that same module instead. Both
// hashes are the ones go.sum uses: of the list sha256sum prints.
const PREPARE = `
h1() { (cd "$1"; find "$2" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-64 | xxd -r -p | base64); }

mkdir -p /out/proxy /out/ports
while read -r path escaped version escaped_version; do
  mod="/out/proxy/$escaped/@v/$escaped_version.mod"
  mkdir -p "\${mod%/*}"
  unzip -p "/in/proxy/$escaped/@v/$escaped_version.zip" "$path@$version/go.mod" > "$mod" 2>/dev/null || true
  # BusyBox's unzip doesn't fail when there is no such file.
  [ -s "$mod" ] || echo "module $path" > "$mod"
  echo '{"Version":"'"$version"'"}' > "\${mod%.mod}.info"
done < /in/modules

: > /out/ports/ports.txt
while read -r path escaped version escaped_version from; do
  echo "$path@$version: ported from $from"
  mkdir -p /tmp/upstream /tmp/port /tmp/from
  unzip -q "/in/proxy/$escaped/@v/$escaped_version.zip" -d /tmp/upstream
  unzip -q "/in/ports/$escaped.zip" -d /tmp/from
  mkdir -p "/tmp/port/\${path%/*}" "/out/ports/\${escaped%/*}"
  port="/tmp/port/$path@$version"
  mv "/tmp/from/$path@$from" "$port"
  patch -p1 --no-backup-if-mismatch -d "$port" < "/in/ports/$escaped.patch"
  cp "/tmp/upstream/$path@$version/go.mod" "$port/go.mod"
  echo "$path $version h1:$(h1 /tmp/upstream "$path@$version") h1:$(h1 /tmp/port "$path@$version")" >> /out/ports/ports.txt
  mv "$port" "/out/ports/$escaped@$escaped_version"
done < /in/ports.list
`;

/** The modules as a proxy that go can use without a network, and the ports of those that need one. */
function module_files(modules: readonly GoModule[]) {
  const zips: Record<string, Artifact> = {};
  const ports: Record<string, Artifact> = {};
  let list = "";
  let port_list = "";
  const flags: string[] = [];
  for (const module of modules) {
    const { path, version } = module;
    const line = `${path} ${escape(path)} ${version} ${escape(version)}`;
    zips[`/${escape(path)}/@v/${escape(version)}.zip`] = archive(module);
    list += `${line}\n`;
    const port = go_port(module);
    if (!port) continue;
    ports[`/${escape(path)}.zip`] = archive(port.from);
    ports[`/${escape(path)}.patch`] = port.patch;
    port_list += `${line} ${port.from.version}\n`;
    if (port.go) flags.push(`-gcflags=${path}/...=-lang=go${port.go}`);
  }
  const prepared = exec({
    label: "go-modules",
    root: tree({
      "/": merge(seed, gnu_patch()),
      "/in/proxy": tree(zips),
      "/in/ports": tree(ports),
      "/in/modules": file(list),
      "/in/ports.list": file(port_list),
    }),
    env: BUILD_ENV,
    argv: ["sh", "-o", "pipefail", "-ec", PREPARE],
  });
  return {
    list: file(list),
    flags,
    ports: tree({ [PORTS]: select(prepared, "/ports") }),
    proxy: tree({ [PROXY]: merge(select(prepared, "/proxy"), tree(zips)) }),
  };
}

// Go unpacks every file of a module, and in memory each one takes at least a
// page of 64 KiB. That is 1.7 GiB for restic, which compiles a fraction of
// them. So a step of its own unpacks them, and the build gets the files that Go
// compiles or embeds. To save memory here too, this drops what Go can't use
// from each module before it unpacks the next.
//
// Every module keeps its go.mod, which Go compares with that of a port. The
// hashes that it checks against go.sum are in cache/download.
const SELECT = String.raw`
out=/out/modules
mkdir -p "$out" "$GOMODCACHE"
while read -r path escaped version escaped_version; do
  go mod download "$path@$version"
  rm "$GOMODCACHE/cache/download/$escaped/@v/$escaped_version.zip"
  module="$GOMODCACHE/$escaped@$escaped_version"
  if grep -rq '^//go:embed ' "$module"; then
    find "$module" -type f -name '*_test.go' -delete
  else
    find "$module" -type f ! \( -name '*.go' ! -name '*_test.go' -o -name '*.[sh]' -o -name '*.syso' -o -name go.mod \) -delete
  fi
done < /in/modules
export GOPROXY=off
go list -deps -f '{{$dir := .Dir}}
  {{- range .GoFiles}}{{$dir}}/{{.}}{{"\n"}}{{end}}
  {{- range .SFiles}}{{$dir}}/{{.}}{{"\n"}}{{end}}
  {{- range .HFiles}}{{$dir}}/{{.}}{{"\n"}}{{end}}
  {{- range .SysoFiles}}{{$dir}}/{{.}}{{"\n"}}{{end}}
  {{- range .EmbedFiles}}{{$dir}}/{{.}}{{"\n"}}{{end}}' "$@" > /tmp/files
cd "$GOMODCACHE"
# One with none of these files needs its directory to count as unpacked.
find . -path ./cache -prune -o -type d -name '*@*' -prune -print | (cd "$out" && xargs -r mkdir -p)
{
  sed -n "s|^$GOMODCACHE/||p" /tmp/files
  find . -path ./cache -prune -o -path '*@*/go.mod' -print
  if [ -d cache/download ]; then find cache/download -type f ! -name '*.lock'; fi
} | cpio -pdm "$out"
`;

/** The files of a program's modules that its packages are built from, unpacked. */
function used_modules(
  src: Artifact,
  { list, ports, proxy }: ReturnType<typeof module_files>,
  args: readonly string[],
): Artifact {
  const selected = exec({
    label: "go-select",
    root: merge(seed, seeds.go, ports, proxy, tree({ "/build": src, "/in/modules": list })),
    cwd: "/build",
    env: {
      ...BUILD_ENV,
      ...GO_ENV,
      GOCACHE: "/tmp/cache",
      GOMODCACHE: "/tmp/modules",
      GOPROXY: `file://${PROXY}`,
      GOSUMDB: "off",
      GOMODPORTS: PORTS,
    },
    argv: ["sh", "-o", "pipefail", "-ec", SELECT, "sh", ...args],
  });
  return tree({ "/usr/share/go": selected });
}

// The cache records when it made each result, which would change the hash of
// this step every time it runs.
const STD = String.raw`
go build std
find "$GOCACHE" -name '*-a' -print0 |
  xargs -0 sed -i -E 's/^(v1 .{64} .{64} .{20}) .{20}$/\1  1000000000000000000/'
rm -f "$GOCACHE/trim.txt" "$GOCACHE/size.txt"
mv "$GOCACHE" /out
`;

/** The compiled standard library, in the cache go looks in. */
const std = () =>
  exec({
    label: "go-std",
    root: merge(seed, seeds.go),
    env: { ...BUILD_ENV, ...GO_ENV, GOCACHE: "/tmp/cache" },
    argv: ["sh", "-ec", STD],
  });

let compiled: Artifact | undefined;

export interface GoOptions {
  /** The main packages to install, such as `["./cmd/gh"]`. Defaults to the source's own directory. */
  readonly packages?: readonly string[];
  /** Strings to set when linking, by package path and name: `{ "main.version": "1.0" }`. */
  readonly variables?: Readonly<Record<string, string>>;
  /** Build tags. */
  readonly tags?: readonly string[];
}

const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/**
 * A recipe's `src`, `root`, `env` and `build` for a Go program:
 *
 * ```ts
 * import modules from "./modules.json" with { type: "json" };
 *
 * lib.pkg(() => ({ name: "app", version: "1.0.0", ...lib.go(lib.source(pin), modules) }));
 * ```
 *
 * `modules.json` pins the archive of each module the program uses, and
 * `node scripts/go-modules.ts app` writes it. The build is `go install` without a
 * network, and Go checks each module against the source's own go.sum. The few
 * modules this platform needs changes to are in `go/ports.ts`. Programs have
 * no C code, and no debug information. Go prints its traces without it.
 */
export function go(src: Artifact, modules: GoModules, options: GoOptions = {}) {
  const { packages = ["."], variables = {}, tags = [] } = options;
  const flags = ["-s", "-w"];
  for (const [name, value] of Object.entries(variables))
    flags.push("-X", quote(`${name}=${value}`));
  const targets = [...(tags.length > 0 ? [`-tags=${tags.join(",")}`] : []), ...packages];
  const files = module_files(parse(modules));
  const used = used_modules(src, files, targets);
  compiled ??= std();
  return {
    src,
    root: merge(seed, seeds.go, files.ports, used, tree({ [CACHE]: compiled })),
    env: {
      ...GO_ENV,
      GOMODCACHE: MODULES,
      GOPROXY: "off",
      GOSUMDB: "off",
      GOMODPORTS: PORTS,
      // Each compiler takes 128 MiB before it first collects garbage, unless
      // this is set. It adds up over hundreds of packages.
      GOGC: "100",
    },
    // Files in a tree are from 1980, and go would end by deleting old ones.
    build: `date +%s > "$GOCACHE/trim.txt"
GOBIN="$out/usr/bin" go install ${[`-ldflags=${flags.join(" ")}`, ...files.flags, ...targets].map(quote).join(" ")}
`,
  };
}
