// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildImage } from "../src/image/build.ts";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { busybox_package, ext4_root, scratch_directory, squashfs_root } from "./assets.ts";

const cli = fileURLToPath(new URL("../src/cli/cli.ts", import.meta.url));
const host_address = new URL("./host-address.ts", import.meta.url).href;

/** Runs the CLI with `input` on stdin and collects its output. */
function lowland(args: string[], input = "") {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(process.execPath, ["--import", host_address, cli, ...args], {
        stdio: "pipe",
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
      child.stdin.end(input);
    },
  );
}

/** An HTTP server that answers every request with `body`, at 198.51.100.1 to guests. */
async function http_server(body: string) {
  const server = createServer((_, response) => response.end(body));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    [Symbol.asyncDispose]: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function sha256(path: string) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

const scratch = await scratch_directory();
let data_disk: string;

before(async () => {
  data_disk = join(scratch.path, "data.ext4");
  await buildImage({
    packages: [busybox_package],
    format: "ext4",
    label: "DATA",
    size: "16M",
    output: data_disk,
  });
});

after(() => scratch[Symbol.asyncDispose]());

describe("lowland run", () => {
  it("runs a command", async () => {
    const result = await lowland(["run", "echo", "hello", "-n"]);
    assert.deepEqual(result, { status: 0, stdout: "hello -n\n", stderr: "" });
  });

  it("boots a kernel-supported image", async () => {
    const image = await squashfs_root(scratch.path);
    const command = ["/bin/busybox", "echo", "squashfs"];
    const result = await lowland(["run", "--image", image, ...command]);
    assert.deepEqual(result, { status: 0, stdout: "squashfs\n", stderr: "" });
  });

  it("reports the command's exit status", async () => {
    assert.equal((await lowland(["run", "sh", "-c", "exit 3"])).status, 3);
    assert.equal((await lowland(["run", "--", "sh", "-c", "kill -TERM $$"])).status, 143);
  });

  it("exits 127 for a missing command and 126 for one that cannot run", async () => {
    const missing = await lowland(["run", "/no/such/command"]);
    assert.equal(missing.status, 127);
    assert.equal(missing.stderr, "lowland run: /no/such/command: command not found\n");
    const unknown = await lowland(["run", "no-such-command"]);
    assert.equal(unknown.status, 127);
    assert.equal(unknown.stderr, "lowland run: no-such-command: command not found\n");
    const unexecutable = await lowland(["run", "/etc"]);
    assert.equal(unexecutable.status, 126);
    assert.match(unexecutable.stderr, /^lowland run: \/etc: cannot execute/);

    await writeFile(join(scratch.path, "app"), "missing a shebang\n", { mode: 0o755 });
    const invalid = await lowland(["run", "-v", `${scratch.path}:/opt:ro`, "/opt/app"]);
    assert.equal(invalid.status, 126);
    assert.equal(invalid.stderr, "lowland run: /opt/app: cannot execute (ENOEXEC)\n");
  });

  it("exits 125 when the machine cannot boot", async () => {
    const result = await lowland(["run", "--image", join(scratch.path, "missing.erofs"), "true"]);
    assert.equal(result.status, 125);
    assert.match(result.stderr, /^lowland run: /);
  });

  it("exits 125 for argument errors", async () => {
    const result = await lowland(["run", "-v", "nowhere"]);
    assert.equal(result.status, 125);
    assert.match(result.stderr, /^lowland run: --volume expects src:\/dst/);
  });

  it("passes stdin through and keeps stdout and stderr separate", async () => {
    const result = await lowland(
      ["run", "--env", "GREETING=hi", "sh", "-c", 'cat; echo "$GREETING" >&2'],
      "line one\nline two\n",
    );
    assert.deepEqual(result, { status: 0, stdout: "line one\nline two\n", stderr: "hi\n" });
  });

  it("runs a shell when no command is given", async () => {
    const result = await lowland(["run"], "echo from the shell\nexit 4\n");
    assert.equal(result.status, 4);
    assert.equal(result.stdout, "from the shell\n");
  });

  it("sets the working directory, / by default", async () => {
    assert.equal((await lowland(["run", "pwd"])).stdout, "/\n");
    assert.equal((await lowland(["run", "--workdir", "/etc", "pwd"])).stdout, "/etc\n");
    assert.equal((await lowland(["run", "-w", "/etc", "pwd"])).stdout, "/etc\n");
  });

  it("boots the requested number of CPUs", async () => {
    const result = await lowland(["run", "--cpus", "2", "nproc"]);
    assert.deepEqual(result, { status: 0, stdout: "2\n", stderr: "" });
  });

  it("reaches the host's network with --network nat", async () => {
    await using server = await http_server("from the host\n");
    const url = `http://198.51.100.1:${server.port}/`;
    const result = await lowland(["run", "--network", "nat", "wget", "-qO-", url]);
    assert.deepEqual(result, { status: 0, stdout: "from the host\n", stderr: "" });
    const isolated = await lowland(["run", "wget", "-qO-", url]);
    assert.notEqual(isolated.status, 0);
  });

  it("gives the machine a network card only with --network nat", async () => {
    const list = ["sh", "-c", "ls /sys/class/net"];
    const none = await lowland(["run", "--network", "none", ...list]);
    assert.deepEqual(none, { status: 0, stdout: "lo\n", stderr: "" });
    const nat = await lowland(["run", "--network", "nat", ...list]);
    assert.deepEqual(nat, { status: 0, stdout: "eth0\nlo\n", stderr: "" });
  });

  it("keeps sending to a host peer that has finished sending", async () => {
    // The server sends a line and half-closes; the guest reads to the end
    // and only then replies.
    const server = createNetServer({ allowHalfOpen: true }, (socket) => {
      let received = "";
      socket.setEncoding("utf8").on("data", (chunk) => (received += chunk));
      socket.on("end", () => {
        replies.push(received);
        socket.end();
      });
      socket.end("ready\n");
    });
    const replies: string[] = [];
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const result = await lowland([
        "run",
        "--network",
        "nat",
        "nc",
        "198.51.100.1",
        String(port),
        "-e",
        "sh",
        "-c",
        "cat >/tmp/received; echo after $(cat /tmp/received)",
      ]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(replies, ["after ready\n"]);
    } finally {
      server.close();
    }
  });

  it("shares a host directory both ways", async () => {
    const shared = join(scratch.path, "shared");
    await mkdir(shared);
    await writeFile(join(shared, "in.txt"), "from the host\n");
    const result = await lowland([
      "run",
      "-v",
      `${shared}:/work`,
      "sh",
      "-c",
      "cat /work/in.txt && echo from the guest > /work/out.txt",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "from the host\n");
    assert.equal(await readFile(join(shared, "out.txt"), "utf8"), "from the guest\n");
  });

  it("shares a host directory read-only", async () => {
    const shared = join(scratch.path, "read-only");
    await mkdir(shared);
    const result = await lowland(["run", "-v", `${shared}:/work:ro`, "touch", "/work/x"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Read-only file system/);
  });

  it("persists writes to an ext4 disk", async () => {
    const write = await lowland([
      "run",
      "-v",
      `${data_disk}:/data`,
      "sh",
      "-c",
      "echo kept > /data/note",
    ]);
    assert.equal(write.status, 0, write.stderr);
    const read = await lowland(["run", "-v", `${data_disk}:/data:ro`, "cat", "/data/note"]);
    assert.deepEqual(read, { status: 0, stdout: "kept\n", stderr: "" });
  });

  it("keeps a disk's data when its terminal window closes", async () => {
    const path = await ext4_root(scratch.path);
    const child = spawn(
      process.execPath,
      [cli, "run", "-v", `${path}:/data`, "sh", "-c"].concat(
        "echo kept > /data/hangup; echo written; exec sleep 100",
      ),
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const closed = new Promise((resolve) => child.on("close", resolve));
    await new Promise((resolve) => child.stdout.once("data", resolve));
    child.kill("SIGHUP");
    assert.equal(await closed, 129);
    const read = await lowland(["run", "-v", `${path}:/data:ro`, "cat", "/data/hangup"]);
    assert.equal(read.stdout, "kept\n", read.stderr);
  });

  it("refuses to attach one disk twice if either is writable", async () => {
    const path = await ext4_root(scratch.path);
    const twice = (...modes: string[]) =>
      lowland(["run", ...modes.flatMap((mode) => ["-v", `${path}:/${mode}:${mode}`]), "true"]);
    const refused = await twice("rw", "ro");
    assert.equal(refused.status, 125);
    assert.match(refused.stderr, /are the same disk/);
    assert.deepEqual(await twice("ro", "O"), { status: 0, stdout: "", stderr: "" });
  });

  it("fails when the host cannot store what a disk was given", async () => {
    const path = await ext4_root(scratch.path);
    // Standing in for a full host disk: writes past 8 MiB of the file fail.
    const child = spawn(
      "bash",
      [
        "-c",
        'ulimit -f 8192; exec "$@"',
        "-",
        process.execPath,
        cli,
        "run",
        "-v",
        `${path}:/data`,
      ].concat(["sh", "-c", "head -c 20000000 /dev/urandom > /data/large; echo done"]),
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(stdout, "done\n");
    assert.match(stderr, /root\.ext4 lost writes: EFBIG/);
    assert.equal(status, 125);
  });

  it("flushes a disk when a host reader closes the output early", async () => {
    const child = spawn(
      process.execPath,
      [cli, "run", "-v", `${data_disk}:/data`, "sh", "-c", "echo early > /data/epipe; yes"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    // Like `| head -n 1`: read the first chunk, then close the pipe.
    child.stdout.once("data", () => child.stdout.destroy());
    const status = await new Promise((resolve) => child.on("close", resolve));
    // The command's own status passes through: SIGPIPE kills yes, as it
    // would on the host.
    assert.equal(status, 141, stderr);
    assert.doesNotMatch(stderr, /lowland|Uncaught/);
    const read = await lowland(["run", "-v", `${data_disk}:/data:ro`, "cat", "/data/epipe"]);
    assert.equal(read.stdout, "early\n");
  });

  it("does not wait for background processes that keep the output open", async () => {
    const started = performance.now();
    const result = await lowland(["run", "sh", "-c", "echo foreground; sleep 1000 &"]);
    assert.deepEqual(result, { status: 0, stdout: "foreground\n", stderr: "" });
    assert.ok(performance.now() - started < 60_000);
  });

  it("delivers all output to a host reader that is slow to read", async () => {
    const child = spawn(process.execPath, [cli, "run", "sh", "-c", "yes | head -c 1048576"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let length = 0;
    // Stall the reader well past the grace period after the command exits.
    child.stdout.pause();
    setTimeout(() => child.stdout.resume(), 2000);
    child.stdout.on("data", (chunk: Buffer) => (length += chunk.byteLength));
    const status = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(status, 0);
    assert.equal(length, 1048576);
  });

  it("fails when its output cannot be written", async () => {
    await using full = await open("/dev/full", "w");
    const child = spawn(process.execPath, [cli, "run", "echo", "lost"], {
      stdio: ["ignore", full.fd, "pipe"],
    });
    let stderr = "";
    child.stderr!.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(status, 125);
    assert.match(stderr, /^lowland run: .*ENOSPC/);
  });

  it("reports a missing volume source", async () => {
    const result = await lowland(["run", "-v", `${join(scratch.path, "absent")}:/work`, "true"]);
    assert.equal(result.status, 125);
    assert.match(result.stderr, /absent does not exist/);
  });

  it("refuses a volume source that is neither a directory nor a file", async () => {
    const fifo = join(scratch.path, "image.fifo");
    execFileSync("mkfifo", [fifo]);
    const result = await lowland(["run", "-v", `${fifo}:/:ro`, "true"]);
    assert.equal(result.status, 125);
    assert.match(result.stderr, /image\.fifo is neither a directory nor a regular file/);
  });

  it("does not change a read-only disk", async () => {
    const before = await sha256(data_disk);
    // The disk mounts and reads, but refuses the write.
    const result = await lowland([
      "run",
      "-v",
      `${data_disk}:/data:ro`,
      "sh",
      "-c",
      "ls /data >/dev/null && touch /data/x",
    ]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Read-only file system/);
    assert.equal(await sha256(data_disk), before);
  });

  it("attaches a root image as a disk", async () => {
    const root = await ext4_root(scratch.path);
    const result = await lowland(["run", "-v", `${root}:/data:ro`, "test", "-x", "/data/bin/sh"]);
    assert.equal(result.status, 0, result.stderr);
  });

  it("reports why a disk did not mount", async () => {
    const empty = join(scratch.path, "empty.img");
    await writeFile(empty, new Uint8Array(1024 * 1024));
    const result = await lowland(["run", "-v", `${empty}:/data`, "true"]);
    assert.equal(result.status, 125);
    assert.match(result.stderr, /^lowland run: mounting .*empty\.img at \/data: EINVAL/);
  });

  it("never changes the root image", async () => {
    const root = await ext4_root(scratch.path);
    const before = await sha256(root);
    const write = await lowland(["run", "--image", root, "sh", "-c", "echo x > /etc/changed"]);
    assert.equal(write.status, 0, write.stderr);
    const read = await lowland(["run", "--image", root, "test", "-e", "/etc/changed"]);
    assert.equal(read.status, 1);
    assert.equal(await sha256(root), before);
  });

  it("overlays a host directory without changing it", async () => {
    const shared = join(scratch.path, "overlaid");
    await mkdir(shared);
    await writeFile(join(shared, "in.txt"), "from the host\n");
    const result = await lowland([
      "run",
      "-v",
      `${shared}:/work:O`,
      "sh",
      "-c",
      "echo changed > /work/in.txt && echo new > /work/out.txt && cat /work/in.txt /work/out.txt",
    ]);
    assert.deepEqual(result, { status: 0, stdout: "changed\nnew\n", stderr: "" });
    assert.equal(await readFile(join(shared, "in.txt"), "utf8"), "from the host\n");
    await assert.rejects(readFile(join(shared, "out.txt")), { code: "ENOENT" });
  });

  it("keeps overlay staging outside a read-only /run volume", async () => {
    const run = join(scratch.path, "run");
    await mkdir(run);
    const result = await lowland([
      "run",
      "-v",
      `${run}:/run:ro`,
      "-v",
      `${data_disk}:/data:O`,
      "sh",
      "-c",
      "echo ok > /data/out && cat /data/out && test ! -e /run/lowland",
    ]);
    assert.deepEqual(result, { status: 0, stdout: "ok\n", stderr: "" });
  });

  it("overlays a disk without changing it", async () => {
    const before = await sha256(data_disk);
    const result = await lowland([
      "run",
      "-v",
      `${data_disk}:/data:O`,
      "sh",
      "-c",
      "echo gone > /data/overlaid && cat /data/overlaid",
    ]);
    assert.deepEqual(result, { status: 0, stdout: "gone\n", stderr: "" });
    assert.equal(await sha256(data_disk), before);
  });

  it("replaces the root with a volume at /", async () => {
    const root = await ext4_root(scratch.path);
    // The canonical image has no /etc/root-marker, and this root does not
    // either until the first run writes it, read-write, into the file.
    const write = await lowland([
      "run",
      "-v",
      `${root}:/`,
      "sh",
      "-c",
      "echo rw > /etc/root-marker",
    ]);
    assert.equal(write.status, 0, write.stderr);
    const read = await lowland(["run", "-v", `${root}:/:ro`, "cat", "/etc/root-marker"]);
    assert.deepEqual(read, { status: 0, stdout: "rw\n", stderr: "" });
    const before = await sha256(root);
    const touch = await lowland(["run", "-v", `${root}:/:ro`, "touch", "/etc/x"]);
    assert.match(touch.stderr, /Read-only file system/);
    assert.equal(await sha256(root), before);
    const rejected = await lowland(["run", "--image", root, "-v", `${root}:/`, "true"]);
    assert.equal(rejected.status, 125);
  });

  it("mounts a tmpfs at /tmp unless a volume is there", async () => {
    const type = ["sh", "-c", "grep ' /tmp ' /proc/mounts | cut -d' ' -f3"];
    assert.equal((await lowland(["run", ...type])).stdout, "tmpfs\n");
    const shared = join(scratch.path, "tmp");
    await mkdir(shared);
    assert.equal((await lowland(["run", "-v", `${shared}:/tmp`, ...type])).stdout, "virtiofs\n");
  });
});
