// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  build,
  exec,
  file,
  prebuilt,
  select,
  httpStore,
  symlink,
  tree,
} from "../../packages/lowland/src/build/index.ts";
import { bootstrap, requires } from "./graph.ts";
import { hostExecutor } from "./host.ts";
import { diskStore } from "../../packages/lowland/src/node/disk-store.ts";

const dir = process.argv[2]!;
// Use the whole disk store as a read-only HTTP fixture, including input
// metadata. The client gets no host paths or executor.
const server = createServer(async (req, res) => {
  if (/^\/(refs|objects)\/[0-9a-f]{64}$/.test(req.url!)) {
    const data = await readFile(join(dir, "store", req.url!)).catch(() => undefined);
    if (data) return res.end(data);
  }
  res.writeHead(404).end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const address = server.address();
  assert(address && typeof address !== "string");
  const store = httpStore("http://127.0.0.1:" + address.port);
  const { busybox } = bootstrap(await readFile(join(dir, "inputs"), "utf8"));
  const hits: string[] = [];
  const result = await build(busybox, {
    store,
    onProgress(e) {
      if (e.type === "done" && e.cached) hits.push(e.label!);
    },
  });
  assert.deepEqual(hits.sort(), ["BusyBox", "Linux UAPI", "compiler-rt", "musl"]);
  const bytes = await (await result.read("/bin/busybox")).arrayBuffer();
  const mod = await WebAssembly.compile(bytes);
  console.log(
    result.hash,
    bytes.byteLength,
    WebAssembly.Module.imports(mod),
    WebAssembly.Module.exports(mod),
  );
} finally {
  server.close();
}

const alpine = prebuilt(await readFile(join(dir, "alpine.hash"), "utf8"));
const native = (path: string) => select(alpine, "/" + path);
const loader = "/lib/ld-musl-x86_64.so.1";
const root = tree({
  "/bin/busybox": native("bin/busybox"),
  [loader]: native(loader),
  "/lib/libc.musl-x86_64.so.1": symlink(loader),
  "/work/input": file("original"),
});
const options = { store: diskStore(join(dir, "store")), executors: [hostExecutor] };
const step = (script: string) =>
  exec({
    root,
    requires,
    cwd: "/work",
    env: { PATH: "/bin" },
    argv: ["/bin/busybox", "sh", "-ec", script],
  });
const out = await build(
  step(`
  test -z "$HOME" && test "$PWD" = /work || exit 1
  test ! -e /nix && test ! -e /sys && test -c /dev/null || exit 1
  test "$(busybox id -u)" = 0
  test "$(busybox hostname)" = lowland
  test "$(busybox awk 'NR>2 {print $1}' /proc/net/dev)" = lo:
  busybox grep -q '^CapEff:.*0000000000000000' /proc/self/status
  busybox grep -q ' /tmp tmpfs ' /proc/mounts
  test "$(busybox stat -c %a /tmp)" = 1777
  echo changed >input
  echo private >/tmp/marker
  busybox mkdir /out
  busybox cp input /out/file
  busybox ln -s /etc/passwd /out/link
`),
  options,
);
assert.equal(await (await out.read("file")).text(), "changed\n");
await assert.rejects(out.read("link"), /not a file/);
const again = await build(step("test ! -e /tmp/marker; busybox cat input > /out"), options);
assert.equal(await (await again.read()).text(), "original");
assert.equal((await build(step("busybox ln -s /abc /out"), options)).target, "/abc");
await assert.rejects(build(step("busybox mkfifo /out"), options), /unsupported output/);
await assert.rejects(build(step("exit 17"), options), /exit code 17/);
const stop = new AbortController();
await assert.rejects(
  build(step("echo started; busybox sleep 30"), {
    ...options,
    signal: stop.signal,
    onProgress(e) {
      if (e.type === "log") stop.abort();
    },
  }),
  /aborted/,
);
console.log("Host and cache checks passed");
