// SPDX-License-Identifier: MIT

// Builds a package the way lowland build --shell does, for shell.test.ts to
// drive on a terminal: node shell-build.ts <instead|on-error|after> [script]

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, file, memoryStore, symlink, tree } from "../src/build/index.ts";
import { ShellExit, shellOptions } from "../src/cli/shell.ts";
import { bootMachine, blockDevice, guestAgent, MountFlags } from "../src/index.ts";
import { rootImage } from "../src/image/index.ts";
import { diskScratch } from "../src/node/index.ts";
import { type Package, pkg } from "../src/pkgs/lib/index.ts";

const [when, script = ""] = process.argv.slice(2) as ["instead" | "on-error" | "after", string?];

async function busybox() {
  const agent = guestAgent();
  await using machine = await bootMachine({
    cpus: 1,
    devices: [agent, blockDevice(await rootImage(), { serial: "system" })],
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-system", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.enterRoot("/system");
  return file(await guest.fs.readFile("/bin/busybox"), { mode: 0o755 });
}

const applets = ["cat", "ls", "mkdir", "poweroff", "sh", "stty", "tty"];
const root = tree({
  "/bin/busybox": await busybox(),
  ...Object.fromEntries(applets.map((name) => [`/bin/${name}`, symlink("busybox")])),
});
const demo = (build: string, buildDeps: Package[] = []) =>
  pkg(() => ({
    name: "demo",
    version: "1",
    root,
    src: tree({ "/input": file("from src\n") }),
    buildDeps,
    cache: () => ({
      buildDeps: [],
      env: { CCACHE_DIR: "/cache/ccache" },
      caches: { "/cache/ccache": "demo" },
    }),
    env: { DEMO: "yes" },
    build: `cat input > $out/result; ls $CCACHE_DIR > $out/cached; echo > $CCACHE_DIR/built; ${build}`,
  }))();

// A failing dependency shows that on-error isn't limited to the target.
const target = when === "on-error" ? demo("", [demo(script)]) : demo(script);
const store = memoryStore();
const directory = await mkdtemp(join(tmpdir(), "lowland-shell-"));
const scratch = diskScratch(directory);
const print = (line: string) => process.stdout.write(`${line}\n`);
const options = shellOptions(when, target, () => {
  print("suspended");
  return () => print("resumed");
});
const controller = new AbortController();
process.once("SIGTERM", () => controller.abort(new Error("stopped")));
const show = async (result: Awaited<ReturnType<typeof build>>) => {
  const text = async (path: string) => JSON.stringify(await (await result.read(path)).text());
  print(`result ${await text("/result")} cache ${await text("/cached")}`);
};

try {
  await show(await build(target, { ...options, store, scratch, signal: controller.signal }));
  // Cached, and then rebuilt with the compiler cache the first build left.
  await show(await build(target, { store, scratch }));
  await show(await build(demo("true"), { store, scratch }));
} catch (error) {
  print(
    error instanceof ShellExit ? `shell exit ${error.code}` : `error ${(error as Error).message}`,
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
process.exit(0);
