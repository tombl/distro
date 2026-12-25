// SPDX-License-Identifier: MIT
// The disks and programs that this repository's tests boot and run in a guest.
// test_asset() finds one in the directory $LOWLAND_TEST_ASSETS, or builds it.
//
//   node scripts/test-assets.ts DIRECTORY
//
// writes them all to a directory, so that CI builds them once.
import { readFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import {
  type Artifact,
  exec,
  file,
  host,
  merge,
  select,
  tree,
} from "../packages/lowland/src/build/index.ts";
import { apkTools, busybox, lib } from "../packages/lowland/src/pkgs/index.ts";
import { write } from "./build.ts";

const repository = new URL("../", import.meta.url);
const source = (path: string) => host(new URL(path, repository));
const script = (path: string) => file(readFileSync(new URL(path, repository)), { mode: 0o755 });

const fixtures = "packages/lowland/test/fixtures";
const kernel_tests = "distro/by-name/basic-init/tests";
const vm_test = "distro/build-support/vm-test";

const programs = exec({
  label: "test programs",
  root: tree({
    "/": lib.seed,
    "/src/fixtures": source(fixtures),
    "/src/tests": source(kernel_tests),
    "/src/vm-test-init.c": source(`${vm_test}/test-init.c`),
  }),
  env: lib.BUILD_ENV,
  cwd: "/src",
  argv: [
    "sh",
    "-ec",
    `mkdir /out
for source in fixtures/*.c vm-test-init.c \
  tests/grow-while-threads-end.c tests/posix-spawn-stress.c \
  tests/remote-memory.c tests/scheduler-handoff.c; do
  name=\${source##*/}
  cc -Wall -Wextra -Werror -Wno-unused-function -Wl,--fatal-warnings -o "/out/\${name%.c}" "$source"
done`,
  ],
});
const program = (name: string) => select(programs, `/${name}`);

const setup = { "/vm-test-setup-dev-fd": script(`${vm_test}/setup-dev-fd.sh`) };
const system = merge(
  lib.apk.install([busybox()]),
  tree({ "/etc/resolv.conf": file("nameserver 192.0.2.1\n"), ...setup }),
);
const with_init = (init: string) => merge(system, tree({ "/init": script(init) }));

/** A disk with a test as its only program, which vm-test-init starts. */
const scenario = (name: string) =>
  lib.erofs(
    tree({
      "/init": program(name),
      "/vm-test-init": program("vm-test-init"),
      "/dev": tree({}),
      "/proc": tree({}),
      "/run": tree({}),
      "/sys": tree({}),
      "/tmp": tree({}),
    }),
  );

const disk_size = 64 * 1024 ** 2;

const assets: Readonly<Record<string, Artifact>> = {
  "rootfs.erofs": lib.erofs(system),
  "rootfs.ext4": lib.ext4(system, { size: disk_size }),
  "boot.cpio": lib.cpio(with_init(`${vm_test}/boot-init.sh`)),
  "lifecycle.erofs": lib.erofs(with_init(`${fixtures}/lifecycle-init.sh`)),
  "getdents-inode": program("getdents-inode"),
  "memory-accounting": program("memory-accounting"),
  "network-test": program("network-test"),
  "user-trap": program("user-trap"),

  "runner-console.erofs": lib.erofs(with_init("packages/runner/console-init.sh")),
  "runner-lifecycle.ext4": lib.ext4(with_init(`${fixtures}/lifecycle-init.sh`), {
    size: disk_size,
  }),
  "runner-rootfs.erofs": lib.erofs(
    merge(
      lib.apk.install([busybox(), apkTools()]),
      tree({ "/init": script("packages/runner/rootfs-init.sh") }),
    ),
  ),

  "grow-while-threads-end.erofs": scenario("grow-while-threads-end"),
  "posix-spawn-stress.erofs": scenario("posix-spawn-stress"),
  "remote-vm.erofs": scenario("remote-memory"),
  "scheduler-handoff.erofs": scenario("scheduler-handoff"),
};

const built = new Map<string, Promise<string>>();

async function build_asset(name: string) {
  const artifact = assets[name];
  if (!artifact) throw new Error(`there is no test asset ${name}`);
  const path = join(import.meta.dirname, "../node_modules/.cache/test-assets", name);
  // Other tests may be reading the file.
  const temporary = `${path}.${process.pid}`;
  await write(artifact, temporary);
  await rename(temporary, path);
  return path;
}

/** The path of one of the assets above. */
export function test_asset(name: string): Promise<string> {
  const directory = process.env.LOWLAND_TEST_ASSETS;
  if (directory) return Promise.resolve(join(directory, name));
  let path = built.get(name);
  if (!path) built.set(name, (path = build_asset(name)));
  return path;
}

if (import.meta.main) {
  const [directory, ...extra] = process.argv.slice(2);
  if (!directory || extra.length) throw new Error("usage: test-assets.ts DIRECTORY");
  for (const [name, artifact] of Object.entries(assets))
    await write(artifact, join(directory, name));
}
