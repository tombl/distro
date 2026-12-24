// SPDX-License-Identifier: MIT

// Portable part. Readers need the input tree hash and store, even if they
// have no native tools, local sources or executor for this architecture.
import {
  type Artifact,
  exec,
  merge,
  prebuilt,
  select,
  tree,
} from "../../packages/lowland/src/build/index.ts";

export const requires = ["linux", "x86_64", "lowland-overlay/v1"] as const;

export function bootstrap(hash: string) {
  const inputs = prebuilt(hash);
  const input = (name: string) => select(inputs, "/" + name);
  const alpine = input("alpine");
  const env = {
    PATH: "/usr/lib/llvm22/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: "/tmp",
    TZ: "UTC",
    LC_ALL: "C",
    SOURCE_DATE_EPOCH: "0",
  };
  function run(label: string, inputs: Record<string, Artifact>, script: string) {
    return exec({
      label,
      requires,
      env,
      root: tree({ "/": alpine, ...inputs }),
      argv: ["/bin/sh", "-ec", script],
    });
  }
  const musl = run(
    "musl",
    {
      "/src.tgz": input("musl"),
    },
    `
  clang --version
  wasm-ld --version
  tar xzf src.tgz
  cd musl-*
  printf 'ARCH=wasm32\\nprefix=/out\\nSHARED_LIBS=\\n' >config.mak
  make -s -j6 install-headers install-libs
  llvm-ar t /out/lib/libc.a | wc -l
  rm /out/lib/musl-gcc.specs
`,
  );
  const headers = run(
    "Linux UAPI",
    { "/linux.tar": input("linux.tar") },
    `
  mkdir src
  cd src
  tar xf /linux.tar
  make -s -j6 HOSTCC=clang headers_install INSTALL_HDR_PATH=/out
`,
  );
  const sysroot = merge(headers, musl);

  // Build the generic, quad-precision and wasm portions of the pinned runtime.
  const builtins = run(
    "compiler-rt",
    { "/sysroot": sysroot, "/rt.tar": input("rt.tar") },
    `
  tar xf rt.tar
  cd compiler-rt/lib/builtins
  sed -n '/^set(GENERIC_SOURCES$/,/^)/p; /^set(GENERIC_TF_SOURCES$/,/^)/p' CMakeLists.txt |
    grep '\\.c$' | xargs -P6 -n10 clang --target=wasm32 -matomics -mbulk-memory -ffreestanding -O2 -I/sysroot/include -c
  clang --target=wasm32 -mexception-handling -c wasm/*.S
  llvm-ar rcs /out *.o
  llvm-ar t /out | wc -l
`,
  );
  const sdk = {
    "/sysroot": sysroot,
    "/builtins.a": builtins,
    "/wasm-clang": input("wasm-clang"),
  };
  const busybox = run(
    "BusyBox",
    {
      ...sdk,
      "/lowland.config": input("config"),
      "/src.tgz": input("busybox"),
    },
    `
  tar xzf src.tgz
  cd busybox-*
  export CFLAGS_busybox=-Wl,--strip-all
  build() { make -s -j6 CC=/wasm-clang HOSTCC=clang CROSS_COMPILE=llvm- SKIP_STRIP=y "$@"; }
  build defconfig >/dev/null
  sed 's/=.*/[= ]/' /lowland.config > changed
  grep -v -f changed .config > unchanged
  cat unchanged /lowland.config > .config
  build oldconfig < /dev/null >/dev/null
  build
  build CONFIG_PREFIX=/out install >/dev/null
  wc -c /out/bin/busybox
`,
  );
  const agent = run(
    "guest agent",
    { ...sdk, "/agent.c": input("agent.c") },
    `
  /wasm-clang -Wall -Wextra -Werror -Wno-error=unused-command-line-argument -Wl,--fatal-warnings -o init agent.c
  touch -d @1 init
  echo init | cpio -o -H newc --renumber-inodes --ignore-devno > /out
`,
  );
  const smoke = exec({
    label: "guest smoke",
    root: busybox,
    env: { PATH: "/bin:/usr/bin" },
    argv: [
      "/bin/sh",
      "-ec",
      'test "$(uname -m)" = wasm; uname -m; echo lowland | tr a-z A-Z > /out; test "$(cat /out)" = LOWLAND',
    ],
  });
  return { busybox, smoke, agent };
}
