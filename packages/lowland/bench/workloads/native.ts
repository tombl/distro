// SPDX-License-Identifier: MIT

// The same workloads on this machine's own Linux: in a sandbox that has only
// the programs native.nix lists and an empty tmpfs, and for booting, in a
// virtual machine.

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Client, parse, runHttp, type Sample } from "./host.ts";

export interface NativeOptions {
  /** What native.nix built. */
  native: string;
  /** The directory with the source archives. */
  inputs: string;
  origin: string;
  packages: readonly string[];
}

const wall = () => performance.timeOrigin + performance.now();

function sandbox({ native, inputs }: NativeOptions) {
  const file = (name: string) => new URL(name, import.meta.url).pathname;
  return [
    ...["--unshare-user", "--unshare-pid", "--unshare-ipc", "--die-with-parent"],
    ...["--ro-bind", "/nix/store", "/nix/store", "--proc", "/proc", "--dev", "/dev"],
    ...["--ro-bind", inputs, "/inputs", "--ro-bind", file("workloads.sh"), "/workloads.sh"],
    ...["--tmpfs", "/tmp", "--tmpfs", "/work"],
    ...[
      "--symlink",
      `${native}/bin`,
      "/bin",
      "--dir",
      "/usr",
      "--symlink",
      `${native}/bin`,
      "/usr/bin",
    ],
    "--clearenv",
    ...["--setenv", "PATH", `${native}/compiler:/bin`],
    ...["--setenv", "BENCH", `${native}/bin/bench`, "--setenv", "INPUTS", "/inputs"],
    // Clang reads extra arguments from here, which leaves out a wrapper script.
    "--setenv",
    "CCC_OVERRIDE_OPTIONS",
    `# ^--sysroot=${native}/sysroot ^--target=wasm32-unknown-linux-musl`,
  ];
}

function run(options: NativeOptions, argv: readonly string[]) {
  const child = spawnSync(`${options.native}/bwrap`, [...sandbox(options), "--", ...argv], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (child.status !== 0)
    throw new Error(`native ${argv.join(" ")}: ${child.stdout}${child.stderr}`);
  return parse(child.stdout);
}

export function nativeScript(options: NativeOptions, reps: number, names: readonly string[]) {
  return run(options, ["sh", "/workloads.sh", String(reps), ...names]);
}

/** What the build tool does to zlib: unpack, configure, make and install. */
export function nativeBuild(options: NativeOptions): Sample[] {
  return run(options, [
    "sh",
    "-ec",
    `export CC=cc CFLAGS=-O2
bench time build-zlib sh -ec 'mkdir /work/z && cd /work/z && tar xzf /inputs/zlib.tar.gz --strip-components=1 &&
./configure --prefix=/usr --static && make -j4 && make DESTDIR=/work/out install' | grep @@`,
  ]).samples;
}

export function nativeDownloads(options: NativeOptions): Sample[] {
  return run(options, [
    "sh",
    "-ec",
    `bench time download-64M wget -q -O /dev/null ${options.origin}/large
bench time apk-add apk --root /work/root --initdb --allow-untrusted --arch wasm32 --usermode \\
  --repository ${options.origin}/apk/wasm32/Packages.adb --no-interactive --quiet add ${options.packages.join(" ")}`,
  ]).samples;
}

/** Node's own fetch and WebSocket, without keep-alive, as the guest's client has none. */
export function nativeClient(port: number): Client {
  const headers = { connection: "close" };
  return {
    fetch: (path) => fetch(`http://127.0.0.1:${port}${path}`, { headers }),
    async echo(count, message) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
      socket.binaryType = "arraybuffer";
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      let left = count;
      await new Promise<void>((resolve) => {
        socket.onmessage = () => (--left === 0 ? resolve() : socket.send(message as BufferSource));
        socket.send(message as BufferSource);
      });
      socket.close();
    },
  };
}

export async function serveNative(options: NativeOptions, port: number) {
  const server = spawn(
    `${options.native}/bin/bench`,
    ["serve", String(port), `${options.inputs}/www`],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  await once(server.stdout, "data");
  return server;
}

export async function nativeHttp(options: NativeOptions): Promise<Sample[]> {
  const port = 20_000 + (process.pid % 10_000);
  const server = await serveNative(options, port);
  try {
    return await runHttp(nativeClient(port));
  } finally {
    server.kill();
  }
}

/** Boots Linux in a KVM virtual machine until its shell has run a command. */
export async function nativeBoot({ native }: NativeOptions): Promise<Sample> {
  const directory = await mkdtemp(join(tmpdir(), "bench-vm-"));
  const start = wall();
  const vm = spawn(`${native}/qemu`, [
    ...["-M", "microvm,accel=kvm", "-cpu", "host", "-smp", "1", "-m", "512", "-no-reboot"],
    ...["-kernel", `${native}/bzImage`, "-initrd", `${native}/initramfs`],
    ...["-append", "console=ttyS0 quiet rdinit=/init", "-display", "none", "-serial", "stdio"],
    ...["-monitor", "none", "-nodefaults"],
  ]);
  let output = "";
  let asked = false;
  try {
    for await (const chunk of vm.stdout) {
      output += chunk;
      if (!asked && /# /.test(output)) {
        asked = true;
        vm.stdin.write("echo usa''ble\n");
      }
      if (output.includes("usable")) return { name: "boot-node-cold", start, ms: wall() - start };
    }
    throw new Error(`the virtual machine stopped: ${output}`);
  } finally {
    vm.kill("SIGKILL");
    await rm(directory, { recursive: true });
  }
}
