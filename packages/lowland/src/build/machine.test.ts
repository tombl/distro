// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { read_artifact } from "../../test/artifact.ts";
import { rootfs } from "../../test/disks.ts";
import { FSError } from "../devices/index.ts";
import { diskScratch, diskStore } from "../node/index.ts";
import * as b from "./index.ts";

// Use the bundled BusyBox as the sole executable. No network, seed, shell
// wrapper, guest packing tools or host filesystem should be needed.
const busybox = b.select(b.image(b.file(await read_artifact(rootfs))), "/usr/bin/busybox");
const root = b.tree({
  "/bin/busybox": busybox,
  "/bin/sh": b.symlink("busybox"),
  "/work": b.union(),
});

function script(command: string, options: Partial<b.ExecOptions> = {}) {
  return b.exec({ root, argv: ["/bin/sh", "-ec", command], ...options });
}

test("a machine builds a reproducible packed tree, with exactly the declared inputs", async () => {
  const step = script(
    `
    test "$PWD" = /work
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

type Fault = (bytes: ArrayBuffer) => ArrayBuffer | Promise<ArrayBuffer>;

/** A blob whose bytes go through `fault`, which can cut them short or throw. */
class FaultyBlob extends Blob {
  readonly #fault: Fault;

  constructor(blob: Blob, fault: Fault) {
    super([blob]);
    this.#fault = fault;
  }

  override slice(...range: Parameters<Blob["slice"]>) {
    return new FaultyBlob(super.slice(...range), this.#fault);
  }

  override async arrayBuffer() {
    return this.#fault(await super.arrayBuffer());
  }
}

function faulty_store(fault: Fault) {
  let broken = false;
  const store = b.memoryStore();
  const get = async (hash: string) => {
    const blob = await store.get(hash);
    return blob && new FaultyBlob(blob, (bytes) => (broken ? fault(bytes) : bytes));
  };
  return {
    store: { ...store, get },
    async set_broken(value: boolean) {
      broken = value;
    },
  };
}

/** Runs `command` with a file to probe, changing the store as `/cache/go` appears. */
async function run_with(
  command: string,
  options: { store: b.Store; scratch: string; change(): Promise<void> },
) {
  const { store, scratch, change } = options;
  let changed: Promise<void> | undefined;
  const root = b.tree({
    "/bin/busybox": busybox,
    "/bin/sh": b.symlink("busybox"),
    "/feature": b.file(`yes\n${"x".repeat(300_000)}`),
  });
  const wait = "echo ready; until test -e /cache/go; do /bin/busybox sleep 0.1; done";
  const result = await b.build(
    b.exec({
      root,
      argv: ["/bin/sh", "-c", `${wait}\n${command}`],
      caches: { "/cache": "signal" },
    }),
    {
      store,
      scratch: diskScratch(scratch),
      onProgress(event) {
        if (event.type !== "log") return;
        changed ??= change().then(async () => {
          const [cache] = await readdir(scratch);
          await writeFile(join(scratch, cache!, "go"), "");
        });
      },
    },
  );
  return (await result.read()).text();
}

// A probe takes an I/O error for the answer "no", and the store would keep it.
for (const [name, message, open] of [
  [
    "missing",
    /reading the root from the store failed/,
    async (dir: string) => ({
      store: diskStore(dir),
      async set_broken(value: boolean) {
        if (!value) return;
        await rm(join(dir, "objects"), { recursive: true });
        await mkdir(join(dir, "objects"));
      },
    }),
  ],
  [
    "short",
    /a file read short: 10 of \d+ bytes/,
    async () => faulty_store((bytes) => bytes.slice(0, 10)),
  ],
  [
    "unreachable",
    /the store failed: connection lost/,
    async () =>
      faulty_store(() => {
        throw new Error("connection lost");
      }),
  ],
] as const)
  test(`a step fails when the store's files go ${name} as it runs, whatever its command says`, async (t) => {
    await Promise.all(
      [0, 3].map(async (status) => {
        const { store, set_broken } = await open(await temporary(t));
        const scratch = await temporary(t);
        const command = `
          /bin/busybox grep -q yes /feature && echo yes > /out && exit
          echo no > /out
          exit ${status}`;
        const run = (broken: boolean) =>
          run_with(command, { store, scratch, change: () => set_broken(broken) });
        await assert.rejects(run(true), message);
        await set_broken(false);
        assert.equal(await run(false), "yes\n");
      }),
    );
  });

test("a step fails when a read from the store fails after its command has ended", async (t) => {
  const { store, set_broken } = faulty_store(async () => {
    await setTimeout(1000);
    throw new Error("connection lost");
  });
  // The shell's own loop, as a program would first have to be read itself.
  const command = "while read -r line; do :; done < /feature & echo done > /out";
  await assert.rejects(
    run_with(command, {
      store,
      scratch: await temporary(t),
      change: () => set_broken(true),
    }),
    /the store failed: connection lost/,
  );
});

test("a step fails when its scratch directory does, whatever its command says", async (t) => {
  const kept = diskScratch(await temporary(t));
  const step = script("echo saved > /cache/file || echo no > /out", {
    caches: { "/cache": "compiler" },
  });
  await Promise.all(
    (["EIO", "ENOSPC", "EROFS", "EACCES"] as const).map(async (code) => {
      const scratch: b.Scratch = {
        async open(id) {
          const fs = await kept.open(id);
          const fail = () => {
            throw new FSError(code);
          };
          return Object.assign(fs, { create: fail, write: fail });
        },
      };
      await assert.rejects(
        b.build(step, { store: b.memoryStore(), scratch }),
        new RegExp(`scratch directory compiler failed: ${code}`),
      );
    }),
  );
});

test("a scratch directory can say no", async (t) => {
  const step = script(
    `
    cd /cache
    echo text > file
    test ! -x file
    test ! -e missing
    ! /bin/busybox mkdir file
    ! /bin/busybox ls file/child
    /bin/busybox mkdir -p dir/child
    ! /bin/busybox rmdir dir
    /bin/busybox chown 1:1 file || :
    echo ok > /out
  `,
    { caches: { "/cache": "answers" } },
  );
  const scratch = diskScratch(await temporary(t));
  const result = await b.build(step, { store: b.memoryStore(), scratch });
  assert.equal(await (await result.read()).text(), "ok\n");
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
  const [size = 0, blocks = 0] = lines[0]!.split(" ").map(Number);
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
  const built = await b.build(busybox, { store: b.memoryStore() });
  await writeFile(join(dir, "busybox"), (await built.read()).stream(), { mode: 0o755 });
  await writeFile(
    join(dir, "count.ts"),
    `
    import { exec, host, symlink, tree } from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
    const root = tree({ "/bin/busybox": host(new URL("./busybox", import.meta.url)), "/bin/sh": symlink("busybox") });
    const command = "echo run >> /cache/runs; /bin/busybox wc -l < /cache/runs > /out";
    export default exec({ root, argv: ["/bin/sh", "-ec", command], caches: { "/cache": "count" } });
  `,
  );
  const cli = fileURLToPath(new URL("../cli/cli.ts", import.meta.url));
  let stores = 0;
  const count = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        cli,
        "build",
        "./count.ts",
        "-o",
        "-",
        "--no-cache",
        "--store",
        `store-${stores++}`,
        ...args,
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
