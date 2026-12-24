// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { guestAgent, MountFlags } from "../src/guest/index.ts";
import { rootImage } from "../src/image/index.ts";
import { bootMachine } from "../src/machine/index.ts";
import { blockDevice } from "../src/devices/index.ts";
import { diskScratch } from "../src/node/index.ts";
import * as b from "../src/build/index.ts";

// Use the bundled BusyBox as the sole executable. No network, seed, shell
// wrapper, guest packing tools or host filesystem should be needed.
let root: b.Artifact;
let busybox: Uint8Array;
before(async () => {
  const agent = guestAgent();
  await using machine = await bootMachine({
    cpus: 1,
    devices: [agent, blockDevice(await rootImage(), { serial: "system" })],
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/rootfs");
  await guest.mount("/dev/disk/by-id/virtio-system", "/rootfs", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  busybox = await guest.fs.readFile("/rootfs/bin/busybox");
  root = b.tree({
    "/bin/busybox": b.file(busybox, { mode: 0o755 }),
    "/bin/sh": b.symlink("busybox"),
    "/work": b.union(),
  });
});

function script(command: string, options: Partial<b.ExecOptions> = {}) {
  return b.exec({ root, argv: ["/bin/sh", "-ec", command], ...options });
}

test("a machine builds a reproducible packed tree, with exactly the declared inputs", async () => {
  const step = script(
    `
    test "$PWD" = /work
    test -z "\${HOME+x}\${TMPDIR+x}"
    test ! -e /etc/passwd
    echo log >&2
    /bin/busybox mkdir -p /out/sub
    printf %s "$TEXT" > /out/sub/file
    /bin/busybox chmod 751 /out/sub/file
    /bin/busybox ln -s sub/file /out/link
    printf %s bom > /out/\uFEFFname
  `,
    { cwd: "/work", env: { TEXT: "hello world" } },
  );
  const results = [];
  for (let i = 0; i < 2; i++) {
    const store = b.memoryStore();
    let log = "";
    const result = await b.build(step, {
      store,
      onProgress(event) {
        if (event.type === "log") log += new TextDecoder().decode(event.chunk);
      },
    });
    assert.equal(log, "log\n");
    assert.equal(await (await result.read("/sub/file")).text(), "hello world");
    assert.equal(await (await result.read("/\uFEFFname")).text(), "bom");
    assert.equal(result.built.packs.length, 1);
    results.push(result.built);
  }
  assert.deepEqual(results[0], results[1]);
  const expected = await b.build(
    b.tree({
      "/sub/file": b.file("hello world", { mode: 0o751 }),
      "/link": b.symlink("sub/file"),
      "/\uFEFFname": b.file("bom"),
    }),
    { store: b.memoryStore() },
  );
  assert.equal(results[0]!.kind === "tree" && results[0]!.hash, expected.hash);
});

test("a command can produce a file or a dangling symlink", async () => {
  const store = b.memoryStore();
  const file = await b.build(script("printf payload > /out"), { store });
  assert.equal(await (await file.read()).text(), "payload");
  const link = await b.build(script("/bin/busybox ln -s missing /out"), { store });
  assert.equal(link.target, "missing");
});

test(
  "abort kills a running machine, rejects with the reason and publishes no result",
  { timeout: 20_000 },
  async () => {
    const store = b.memoryStore();
    const controller = new AbortController();
    const reason = new Error("cancelled by test");
    let key = "";
    await assert.rejects(
      b.build(script("echo ready; while :; do :; done"), {
        store,
        signal: controller.signal,
        onProgress(event) {
          if (event.type === "log") {
            key = event.key;
            controller.abort(reason);
          }
        },
      }),
      (error) => error === reason,
    );
    assert.ok(key);
    assert.equal(await store.getRef(key), undefined);
  },
);

test("failed and missing outputs never publish a step ref", async () => {
  const store = b.memoryStore();
  for (const [command, message] of [
    ["echo failed >&2; echo partial > /out; exit 9", /demo: exit code 9\nfailed/],
    [":", /\/out/],
    ["/bin/busybox mkfifo /out", /\/out is not a file/],
    ["/bin/busybox truncate -s 1073741824 /out", /size limit exceeded/],
  ] as const) {
    let key = "";
    await assert.rejects(
      b.build(script(command, { label: "demo" }), {
        store,
        onProgress(event) {
          key = event.key;
        },
      }),
      message,
    );
    assert.ok(key);
    assert.equal(await store.getRef(key), undefined);
  }
});

test("the files of a step share one limit, which leaves the kernel some memory", async () => {
  const step = script(
    `
    for path in / /run /tmp /cache; do
      echo $(/bin/busybox stat -f -c "%S %b" $path)
    done > /out
    /bin/busybox awk '/^MemTotal/ { print $2 }' /proc/meminfo >> /out
  `,
    { caches: { "/cache": "none" } },
  );
  const result = await b.build(step, { store: b.memoryStore() });
  const lines = (await (await result.read()).text()).trimEnd().split("\n");
  const memory = Number(lines.pop()) * 1024;
  assert.equal(lines.length, 4);
  assert.equal(new Set(lines).size, 1, lines.join(", "));
  const [size = 0, blocks = 0] = lines.join(" ").split(" ").map(Number);
  const share = (size * blocks) / memory;
  assert.ok(share > 0.85 && share < 0.95, `${share} of memory`);
});

async function temporary(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lowland-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("scratch directories persist across stores and failures, and start empty without a scratch", async (t) => {
  const dir = await temporary(t);
  // A fresh store and scratch each time, as in a new process.
  const run = async (command: string, scratch?: b.Scratch, id = "compiler") => {
    const step = script(command, { caches: { "/cache": id } });
    const result = await b.build(step, { store: b.memoryStore(), scratch });
    return (await result.read()).text();
  };
  const list = "/bin/busybox ls -A /cache > /out";
  await run(
    "/bin/busybox mkdir /cache/dir; echo saved > /cache/tmp; /bin/busybox mv /cache/tmp /cache/dir/file; : > /out",
    diskScratch(dir),
  );
  assert.equal(await run("/bin/busybox cat /cache/dir/file > /out", diskScratch(dir)), "saved\n");
  await assert.rejects(
    run("echo partial > /cache/failed; exit 2", diskScratch(dir)),
    /exit code 2/,
  );
  assert.equal(await run(list, diskScratch(dir)), "dir\nfailed\n");
  assert.equal(await run(list, diskScratch(dir), "other"), "");
  assert.equal(await run("echo lost > /cache/file; : > /out"), "");
  assert.equal(await run(list), "");
});

test("one step can mount several scratch directories, and one at two paths", async (t) => {
  const scratch = diskScratch(await temporary(t));
  const step = script(
    `
    echo shared > /cache/one/file
    echo separate > /cache/two/file
    /bin/busybox cat /cache/same/file /cache/two/file > /out
  `,
    { caches: { "/cache/one": "first", "/cache/same": "first", "/cache/two": "second" } },
  );
  const result = await b.build(step, { store: b.memoryStore(), scratch });
  assert.equal(await (await result.read()).text(), "shared\nseparate\n");
});

test("machines running at once share a scratch directory", { timeout: 60_000 }, async (t) => {
  const dir = await temporary(t);
  // Each waits for the other's file, looking for it before it exists, and
  // only one can win a name that both create.
  const peer = (own: string, other: string) =>
    script(
      `
      test ! -e /cache/${other} || :
      echo from-${own} > /cache/${own}.tmp
      /bin/busybox mv /cache/${own}.tmp /cache/${own}
      until test -e /cache/${other}; do /bin/busybox sleep 0.05; done
      /bin/busybox cat /cache/${other} > /out
      if /bin/busybox mkdir /cache/lock 2>/dev/null; then echo won >> /out; fi
    `,
      { caches: { "/cache": "shared" } },
    );
  const outputs = await Promise.all(
    [peer("a", "b"), peer("b", "a")].map(async (step) => {
      const result = await b.build(step, { store: b.memoryStore(), scratch: diskScratch(dir) });
      return (await result.read()).text();
    }),
  );
  assert.match(outputs[0]!, /^from-b\n/);
  assert.match(outputs[1]!, /^from-a\n/);
  assert.equal(outputs.filter((output) => output.endsWith("won\n")).length, 1);
});

test("the command line keeps scratch directories unless told not to", async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, "busybox"), busybox, { mode: 0o755 });
  await writeFile(
    join(dir, "count.ts"),
    `
    import { exec, host, symlink, tree } from ${JSON.stringify(new URL("../src/build/index.ts", import.meta.url).href)};
    const root = tree({ "/bin/busybox": host(new URL("./busybox", import.meta.url)), "/bin/sh": symlink("busybox") });
    const command = "echo run >> /cache/runs; /bin/busybox wc -l < /cache/runs > /out";
    export default exec({ root, argv: ["/bin/sh", "-ec", command], caches: { "/cache": "count" } });
  `,
  );
  const cli = fileURLToPath(new URL("../src/cli/cli.ts", import.meta.url));
  let stores = 0;
  const count = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        ...[cli, "build", "./count.ts", "-o", "-", "--no-cache"],
        ...["--store", `store-${stores++}`, ...args],
      ],
      { cwd: dir, env: { ...process.env, XDG_CACHE_HOME: join(dir, "xdg") } },
    );
    return Number(stdout);
  };
  assert.equal(await count("--no-scratch"), 1);
  await assert.rejects(readdir(join(dir, "xdg")), { code: "ENOENT" });
  assert.equal(await count(), 1);
  assert.equal(await count(), 2);
  assert.equal(await count("--no-scratch"), 1);
  assert.deepEqual(await readdir(join(dir, "xdg/lowland")), ["scratch"]);
});

test("scratch paths cannot leave the build root or replace it", () => {
  for (const path of ["/", "/../elsewhere", "/dir/./child", "/dir//child", "relative"]) {
    assert.throws(() => script(":", { caches: { [path]: "scratch" } }), /paths/);
  }
});
