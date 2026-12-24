// SPDX-License-Identifier: MIT

// The host's half of the workloads. It runs in Node and in a page, so it only
// imports what both have.

import { blockDevice, type BlockStorage, entropyDevice, networkDevice } from "lowland/devices";
import { type Guest, guestAgent, MountFlags } from "lowland/guest";
import { bootMachine, type Device, type Machine } from "lowland/machine";
import {
  dhcpServer,
  ethernetNetwork,
  fetchToHttp,
  httpToFetch,
  type HttpHandler,
  ipv4Host,
} from "lowland/network";

export interface System {
  readonly machine: Machine;
  readonly guest: Guest;
  /** What to add to the guest's wall clock for the page's, in milliseconds. */
  readonly skew: number;
  /** The guest's web server, once `serve()` has started it. */
  serve(): Promise<HttpHandler>;
}

/** One timed interval: when it started on the wall clock, and how long it took. */
export interface Sample {
  name: string;
  /** Milliseconds since the epoch. */
  start: number;
  ms: number;
  /** Processes started meanwhile. */
  processes?: number;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const GATEWAY = "192.0.2.1";
const wall = () => performance.timeOrigin + performance.now();

async function enter(guest: Guest) {
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/disk/by-id/virtio-root", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/system");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.enterRoot("/system");
  for (const path of ["/run", "/tmp", "/work"]) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount("tmpfs", path, { type: "tmpfs" });
  }
}

/** Boots as `lowland run` does, and returns once a shell on a terminal has run a command. */
export async function bootShell(root: BlockStorage): Promise<Sample & { phases: number[] }> {
  const start = wall();
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    devices: [agent, entropyDevice(), blockDevice(root, { serial: "root" })],
  });
  const phases = [wall() - start];
  try {
    const guest = await agent.init(machine);
    phases.push(wall() - start);
    await enter(guest);
    phases.push(wall() - start);
    const shell = await guest.spawn(["sh"], { terminal: true });
    const input = shell.stdin.getWriter();
    // The quotes keep the terminal's echo of this from matching.
    await input.write(encoder.encode("echo usa''ble\n"));
    let output = "";
    for await (const chunk of shell.stdout) {
      output += decoder.decode(chunk, { stream: true });
      if (output.includes("usable")) break;
    }
    return { name: "boot", start, ms: wall() - start, phases };
  } finally {
    await machine.close();
  }
}

/** Boots the benchmark's disk with a network, which reaches `fetch` by HTTP. */
export async function bootSystem(
  root: BlockStorage,
  cpus: number,
  fetch: (url: URL) => Promise<Response>,
  devices: readonly Device[] = [],
): Promise<System> {
  const lan = ethernetNetwork();
  const router = ipv4Host(lan, `${GATEWAY}/24`);
  const dhcp = dhcpServer(router, { gateway: router.address });
  router.listenTcp(
    80,
    httpToFetch((request) => fetch(new URL(request.url))),
  );
  const nic = networkDevice(lan, { dhcp: true });
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus,
    devices: [agent, entropyDevice(), blockDevice(root, { serial: "root" }), nic, ...devices],
  });
  const guest = await agent.init(machine);
  await enter(guest);
  const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
  // The guest's clock is behind by part of its boot. The quickest answer says by
  // how much, to within half of what it took.
  let skew = 0;
  let quickest = Infinity;
  for (let i = 0; i < 8; i++) {
    const before = wall();
    const { stdout } = await guest.run(["/bench", "clock"]);
    const took = wall() - before;
    if (took >= quickest) continue;
    quickest = took;
    skew = before + took / 2 - Number(decoder.decode(stdout)) / 1e6;
  }
  return {
    machine,
    guest,
    skew,
    async serve() {
      const server = await guest.spawn(["/bench", "serve", "8080", "/inputs/www"]);
      const reader = server.stdout.getReader();
      if (!decoder.decode((await reader.read()).value).startsWith("serving"))
        throw new Error("the guest's web server did not start");
      return fetchToHttp(({ signal }) => router.connect(address, { port: 8080, signal }));
    },
  };
}

/** Reads the lines `bench time` and `bench micro` print. */
export function parse(
  text: string,
  skew = 0,
): { samples: Sample[]; micro: Record<string, string> } {
  const samples: Sample[] = [];
  const micro: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const [kind, name, a, b, , processes] = line.split(" ");
    if (kind === "@@")
      samples.push({
        name: name!,
        start: Number(a) / 1e6 + skew,
        ms: Number(b) / 1e6,
        processes: Number(processes),
      });
    if (kind === "micro") micro[name!] = `${a} ${b}`;
  }
  return { samples, micro };
}

/** Runs workloads.sh, whose text is `script`, in the guest. */
export async function runScript(
  system: System,
  script: string,
  reps: number,
  names: readonly string[],
) {
  const { status, stdout, stderr } = await system.guest.run(
    ["sh", "-c", script, "workloads.sh", String(reps), ...names],
    { env: { BENCH: "/bench", INPUTS: "/inputs" } },
  );
  if (!status.success) throw new Error(`${names}: ${decoder.decode(stderr)}`);
  return parse(decoder.decode(stdout), system.skew);
}

async function timed(name: string, run: () => Promise<void>): Promise<Sample> {
  const start = wall();
  await run();
  return { name, start, ms: wall() - start };
}

const SMALL = 1000;
const LARGE = 64 * 1024 * 1024;
const MESSAGES = 1000;

async function drain(response: Response, size: number) {
  let received = 0;
  for await (const chunk of response.body!) received += chunk.byteLength;
  if (received !== size) throw new Error(`received ${received} bytes instead of ${size}`);
}

/** A client of the HTTP and WebSocket server, in the guest or native. */
export interface Client {
  fetch(path: string): Promise<Response>;
  /** Sends each message once the last has come back. */
  echo(count: number, message: Uint8Array): Promise<void>;
}

export function guestClient(http: HttpHandler): Client {
  const origin = "http://guest.example";
  return {
    fetch: (path) => http(new Request(origin + path)),
    async echo(count, message) {
      const events = http.webSocket(new URL("ws://guest.example/"), {
        origin,
        signal: AbortSignal.timeout(60_000),
      });
      let left = count;
      let send: ((data: Uint8Array) => Promise<void>) | undefined;
      let close: (() => Promise<void>) | undefined;
      for await (const event of events) {
        if (event.type === "open") {
          send = event.send as (data: Uint8Array) => Promise<void>;
          close = event.close;
        } else if (event.type === "message") {
          if (--left === 0) {
            await close!();
            continue;
          }
        } else {
          return;
        }
        await send!(message);
      }
    },
  };
}

export async function runHttp(client: Client): Promise<Sample[]> {
  const samples: Sample[] = [];
  // Warm up the connection path and the server.
  for (let i = 0; i < 50; i++) await drain(await client.fetch("/small"), 1024);
  samples.push(
    await timed("http-1000", async () => {
      for (let i = 0; i < SMALL; i++) await drain(await client.fetch("/small"), 1024);
    }),
  );
  samples.push(await timed("http-64M", async () => drain(await client.fetch("/large"), LARGE)));
  samples.push(await timed("websocket-1000", () => client.echo(MESSAGES, new Uint8Array(1024))));
  return samples;
}

/** Downloads from the page, and installs packages from it. */
export async function runDownloads(system: System, packages: readonly string[]) {
  const url = `http://${GATEWAY}`;
  const script = `set -e
/bench time download-64M wget -q -O /dev/null ${url}/large
rm -rf /work/root
/bench time apk-add apk --root /work/root --initdb --allow-untrusted --arch wasm32 \\
  --repository ${url}/apk/wasm32/Packages.adb --no-interactive --quiet add ${packages.join(" ")}
rm -rf /work/root`;
  const { status, stdout, stderr } = await system.guest.run(["sh", "-c", script]);
  if (!status.success)
    throw new Error(`downloads: ${decoder.decode(stdout)}${decoder.decode(stderr)}`);
  return parse(decoder.decode(stdout), system.skew).samples;
}
