// SPDX-License-Identifier: MIT
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type Artifact,
  build,
  exec,
  fetch,
  host,
  merge,
  prebuilt,
  select,
  tree,
} from "../../packages/lowland/src/build/index.ts";
import { diskStore } from "../../packages/lowland/src/node/disk-store.ts";
import { hostExecutor } from "./host.ts";
import { patch } from "./apk.ts";
import { requires } from "./graph.ts";
const dir = process.argv[2]!;
const store = diskStore(join(dir, "store"));
const alpine = prebuilt(await readFile(join(dir, "alpine.hash"), "utf8"));
const input = (name: string) => host(pathToFileURL(join(dir, name)));
const script = (name: string) => host(new URL(name, import.meta.url));
const llvm = input("llvm.tgz");
function run(label: string, inputs: Record<string, Artifact>, command: string) {
  return exec({
    label,
    requires,
    root: tree({ "/": alpine, ...inputs }),
    env: {
      PATH: "/usr/lib/llvm22/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: "/tmp",
      LC_ALL: "C",
      TZ: "UTC",
      SOURCE_DATE_EPOCH: "0",
    },
    argv: ["/bin/sh", "-ec", command],
  });
}
const native = run(
  "native LLVM",
  {
    "/llvm.tgz": llvm,
    "/native.sh": script("native.sh"),
  },
  "sh /native.sh",
);
const preflight = run(
  "native compiler smoke",
  {},
  `
set -ex
clang --version
which ninja
ninja --version
cmake --version
which llvm-ar llvm-ranlib wasm-ld ld.lld
echo '#include <iostream>
int main(){std::cout << "hello" << std::endl;}' > test.cpp
clang++ -fuse-ld=lld test.cpp -o test
./test >/out
`,
);
const headers = run(
  "Linux UAPI",
  { "/linux.tar": input("linux.tar") },
  `
mkdir src
cd src
tar xf /linux.tar
make -s -j9 HOSTCC=clang headers_install INSTALL_HDR_PATH=/out
`,
);
const musl = run(
  "musl",
  {
    "/opt": native,
    "/src.tgz": fetch(
      "https://codeload.github.com/tombl/musl/tar.gz/1b8ad51e149e7ea54752bce22ce234ccc1d2f4a5",
      "sha256-17uZqA1LpcfSradDNkb/8tT1e4K6bgPHOM6beVJ13Ek=",
    ),
  },
  `
export PATH=/opt/bin:$PATH
clang --version
tar xzf src.tgz
cd musl-*
printf 'ARCH=wasm32\nprefix=/out\nSHARED_LIBS=\n' >config.mak
make -s -j9 install-headers install-libs
llvm-ar t /out/lib/libc.a | wc -l
rm /out/lib/musl-gcc.specs
`,
);
const base = merge(headers, musl);
const runtimes = run(
  "wasm runtimes",
  { "/opt": native, "/sysroot": base, "/llvm.tgz": llvm, "/runtimes.sh": script("runtimes.sh") },
  "sh /runtimes.sh",
);
const sdk = {
  "/opt": merge(native, tree({ "/lib/clang": select(runtimes, "/lib/clang") })),
  "/sysroot": merge(base, runtimes),
};
const probe = run(
  "cross C++",
  { ...sdk, "/throw.cpp": script("throw.cpp") },
  `
export PATH=/opt/bin:$PATH
clang++ --target=wasm32-unknown-linux-musl --sysroot=/sysroot -v -O1 \
  -mllvm -wasm-enable-sjlj -mllvm -wasm-enable-eh -mllvm -wasm-use-legacy-eh=false \
  -Wl,--max-memory=268435456,-z,stack-size=8388608 /throw.cpp -o /out
wc -c /out
`,
);
const smoke = exec({ label: "guest exception", root: tree({ "/throw": probe }), argv: ["/throw"] });
const guestInputs = {
  ...sdk,
  "/llvm.tgz": llvm,
  "/guest.sh": script("guest.sh"),
  "/patch": patch,
  "/port.patch": script("wasm-port-23.patch"),
  "/atexit.c": script("../../bootstrap/by-name/clang/cxa-thread-atexit.c"),
};
const guest = run("guest clang and lld", guestInputs, "sh /guest.sh");
// Reuse the objects of an interrupted full build, or ask Ninja for this subset alone.
const parts = process.argv.includes("--saved-parts")
  ? input("parts")
  : run("Clang driver types and LLVM demangler", guestInputs, "sh /guest.sh parts");
const component = run(
  "link Clang and LLVM components",
  {
    ...sdk,
    "/parts": parts,
    "/llvm.tgz": llvm,
    "/component.cpp": script("component.cpp"),
  },
  `
export PATH=/opt/bin:$PATH
tar xzf /llvm.tgz llvm/include clang/include
cp -r /parts/Config/. /llvm/include/llvm/Config/
clang++ --target=wasm32-unknown-linux-musl --sysroot=/sysroot -std=c++17 -DNDEBUG -O0 \
  -I/llvm/include -I/clang/include -mllvm -wasm-enable-sjlj -mllvm -wasm-enable-eh -mllvm -wasm-use-legacy-eh=false \
  -Wl,--max-memory=268435456,-z,stack-size=8388608 /component.cpp /parts/Types.cpp.o /parts/libLLVMDemangle.a -o /out
wc -c /out
`,
);
const partial = exec({
  label: "guest Clang and LLVM component check",
  root: tree({ "/component": component }),
  argv: ["/component"],
});
// Only target files here. The Clang resource headers are target-independent.
const usr = merge(
  guest,
  base,
  runtimes,
  tree({ "/lib/clang/23/include": select(native, "/lib/clang/23/include") }),
);
const guestcc = exec({
  label: "compile C++ inside Lowland",
  root: tree({ "/usr": usr, "/throw.cpp": script("throw.cpp") }),
  env: { PATH: "/usr/bin", HOME: "/tmp", LC_ALL: "C" },
  argv: [
    "/usr/bin/clang++",
    "-v",
    "-O0",
    "-mllvm",
    "-wasm-enable-sjlj",
    "-mllvm",
    "-wasm-enable-eh",
    "-mllvm",
    "-wasm-use-legacy-eh=false",
    "-Wl,--max-memory=268435456,-z,stack-size=8388608",
    "/throw.cpp",
    "-o",
    "/out",
  ],
});
const guestsmoke = exec({
  label: "guest-built exception",
  root: tree({ "/throw": guestcc }),
  argv: ["/throw"],
});
const targets: Record<string, Artifact> = {
  native,
  preflight,
  headers,
  musl,
  runtimes,
  probe,
  smoke,
  guest,
  parts,
  component,
  partial,
  guestcc,
  guestsmoke,
  usr,
};
const mode = process.argv[3] ?? "native";
if (!Object.hasOwn(targets, mode)) throw Error("unknown target " + mode);
const cached = process.argv.includes("--cached");
const result = await build(targets[mode]!, {
  store,
  jobs: 1,
  offline: cached,
  executors: cached ? [] : [hostExecutor],
  onProgress(e) {
    if (e.type === "log") process.stderr.write(e.chunk);
    else
      console.error(
        new Date().toISOString(),
        e.type,
        e.label,
        e.type === "done" ? [e.cached, Math.round(e.ms)] : "",
      );
  },
});
console.log(mode, result.hash);
await writeFile(join(dir, mode + ".hash"), result.hash!);
if (mode === "smoke" || mode === "guestsmoke") {
  const text = await (await result.read()).text();
  console.log(text);
  if (text !== "caught runtime_error; destructors=1\n") throw Error("unexpected guest result");
}
if (mode === "partial") {
  const text = await (await result.read()).text();
  console.log(text);
  if (text !== "c++ foo(int)\n") throw Error("unexpected component result");
}
