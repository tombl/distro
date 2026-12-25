// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { openAsBlob } from "node:fs";
import test from "node:test";
import { testAsset } from "../../../../scripts/test-assets.ts";
import { directory, file as file_node, list, symlink as symlink_node } from "../../test/trees.ts";
import type { ImageNode } from "../erofs.ts";
import {
  type Artifact,
  build,
  type BuildOptions,
  exec,
  file,
  image,
  machineExecutor,
  memoryStore,
  merge,
  select,
  symlink,
  tree,
} from "./index.ts";

const system = image(file(await openAsBlob(await testAsset("rootfs.erofs"))));
const executor = machineExecutor({ cpus: 2 });

const shell = (script: string, inputs: Record<string, Artifact> = {}, options = {}) =>
  exec({
    root: merge(system, tree(inputs)),
    argv: ["sh", "-ec", script],
    label: "the script",
    ...options,
  });

const run = (artifact: Artifact, options: Partial<BuildOptions> = {}) =>
  build(artifact, { store: memoryStore(), executor, ...options });

const text = async (node: ImageNode) => (node.type === "file" ? node.data.text() : node.type);

test("a command makes a directory from its root", async () => {
  const script = `
    mkdir -p /out/many /out/sticky/empty
    chmod 1777 /out/sticky
    tr a-z A-Z < /in/text > /out/text
    /in/program > /out/program
    chmod 4711 /out/program
    ln -s ../in/text /out/link
    ln /out/text /out/again
    : > /out/empty
    head -c 3000000 /dev/zero | tr '\\0' x > /out/large
    i=0
    while [ $i -lt 300 ]; do echo $i > /out/many/$i; i=$((i + 1)); done
  `;
  const step = shell(script, {
    "/in/text": file("hello"),
    "/in/program": file("#!/bin/sh\npwd\n", { mode: 0o755 }),
  });
  const text = file_node("HELLO");
  const expected = directory({
    many: directory(
      Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`${i}`, file_node(`${i}\n`)])),
    ),
    sticky: directory({ empty: directory({}) }, 0o1777),
    text,
    program: file_node("/\n", 0o4711),
    link: symlink_node("../in/text"),
    again: text,
    empty: file_node(""),
    large: file_node("x".repeat(3_000_000)),
  });
  assert.deepEqual(await list(await run(step)), await list(expected));
});

test("a command sees its own settings, a writable root and nothing else", async () => {
  const script = `
    echo "$PWD $NAME $PATH"
    ls -A /tmp /run
    echo changed > /in
    cat /in
    nproc
    ls /sys/class/net
  `;
  const step = shell(
    `{ ${script} } > /out`,
    { "/in": file("in"), "/tmp/hidden": file("") },
    { cwd: "/etc", env: { NAME: "value", PATH: "/usr/bin:/bin" } },
  );
  assert.equal(
    await text(await run(step)),
    "/etc value /usr/bin:/bin\n/run:\n\n/tmp:\nchanged\n2\nlo\n",
  );
});

test("a command can leave a file or a symbolic link, for the next one", async () => {
  const first = shell("echo one > /out");
  const link = shell("ln -s /nowhere /out");
  const second = shell("cat /a > /out; readlink /b >> /out", { "/a": first, "/b": link });
  assert.equal(await text(await run(second)), "one\n/nowhere\n");
});

test("the output of a command is reported in order, and again if it fails", async () => {
  const output: string[] = [];
  const decoder = new TextDecoder();
  const step = shell(`
    exec 2>&1
    i=0
    while [ $i -lt 200 ]; do echo out $i; echo err $i >&2; i=$((i + 1)); done
    exit 3
  `);
  await assert.rejects(
    run(step, {
      onProgress: (event) => {
        if (event.type === "log") output.push(decoder.decode(event.output));
      },
    }),
    /^Error: the script ended with code 3\n[^]*out 199\nerr 199$/,
  );
  const lines = Array.from({ length: 200 }, (_, i) => `out ${i}\nerr ${i}\n`);
  assert.equal(output.join(""), lines.join(""));
});

test("steps that can't work say why", async () => {
  await assert.rejects(run(shell("kill -9 $$")), /the script ended with signal SIGKILL/);
  await assert.rejects(run(shell("echo hello")), /the script left nothing at \/out\nhello$/);
  await assert.rejects(run(shell("mkfifo /out")), /\/out is not a file, directory or symbolic/);
  await assert.rejects(run(shell("", { "/init": file("") })), /the script has an \/init/);
  await assert.rejects(run(exec({ root: system, argv: ["missing"] })), /ENOENT|no such file/i);
});

test("a machine that stops ends the step", async () => {
  await assert.rejects(run(shell("poweroff -f; sleep 60")), /machine stopped while it ran the scr/);
});

test("cancelling stops the machine", async () => {
  const controller = new AbortController();
  const running = run(shell("echo started; sleep 1000"), {
    signal: controller.signal,
    onProgress: (event) => {
      if (event.type === "log") controller.abort(new Error("enough"));
    },
  });
  await assert.rejects(running, /^Error: enough$/);
});

test("part of a system is a root too", async () => {
  const root = tree({
    "/bin/busybox": select(system, "/bin/busybox"),
    "/bin/sh": symlink("busybox"),
  });
  const step = exec({ root, argv: ["/bin/sh", "-c", "echo /* > /out"] });
  assert.equal(await text(await run(step)), "/bin /dev /mnt /proc /run /sys /tmp\n");
});
