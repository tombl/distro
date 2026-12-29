import {
  blockDevice,
  bootMachine,
  consoleDevice,
  entropyDevice,
  ethernetNetwork,
  type Machine,
  type Device,
} from "../src/machine/index.ts";
import { type Guest, guestAgent, MountFlags } from "../src/guest/index.ts";
import type { MachinePluginInput } from "../src/machine/plugin.ts";
import type { Network, NetworkAttachment } from "../src/network/index.ts";
import { network_on } from "../src/network/network.ts";
import { resolve4 } from "node:dns/promises";
import { once } from "node:events";
import { createConnection } from "node:net";
import { Duplex } from "node:stream";
import { test, type TestContext } from "node:test";
import { read_artifact } from "./artifact.ts";
import * as disks from "./disks.ts";
import { closed_input, console_output } from "./helpers.ts";
import { memory_storage } from "./storage.ts";

const [rootfs, network_test, user_trap] = (await Promise.all(
  [disks.rootfs, disks.network_test, disks.user_trap].map(read_artifact),
)) as [Uint8Array, Uint8Array, Uint8Array];

/** One `connectTcp` invocation, observed from the host. */
export interface OutboundSession {
  readonly target: { readonly hostname: string; readonly port: number };
  readonly signal: AbortSignal;
  /** How each direction's `pipeTo` ended: guest to host, then host to guest. */
  readonly pipes: Promise<PromiseSettledResult<void>[]>;
}

export interface TestFixture {
  network: Network;
  /** Every outbound TCP session the guests have opened, in order. */
  outbound: OutboundSession[];
  /**
   * Target ports whose `connectTcp` keeps running after both pipes settle,
   * until the session's signal aborts, like a host socket still flushing.
   */
  lingering: Set<number>;
  spawn(devices?: readonly Device[]): Promise<TestGuest>;
}

/** Boots the EROFS test system beneath a writable overlay. Its disk is /dev/vda. */
export async function boot_system(
  plugins: readonly MachinePluginInput[] = [],
  agent = guestAgent(),
) {
  const machine = await bootMachine({
    cpus: 1,
    plugins: [blockDevice(memory_storage(rootfs)), agent, ...plugins],
  });
  const guest = await agent.init(machine);
  for (const path of ["/lower", "/overlay", "/system"]) await guest.fs.mkdir(path);
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.mount("tmpfs", "/overlay", { type: "tmpfs" });
  await guest.fs.mkdir("/overlay/upper");
  await guest.fs.mkdir("/overlay/work");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/overlay/upper,workdir=/overlay/work",
  });
  await guest.enterRoot("/system");
  for (const path of ["/run", "/tmp"]) await guest.mount("tmpfs", path, { type: "tmpfs" });
  return { machine, guest };
}

export interface TestGuest extends Guest {
  readonly machine: Machine;
  readonly network: NetworkAttachment;
}

export function guest_test(
  name: string,
  fn: (t: TestContext, fixture: TestFixture) => Promise<void>,
  ethernet = ethernetNetwork(),
) {
  test(name, async (t) => {
    const outbound: OutboundSession[] = [];
    const lingering = new Set<number>();
    const network = network_on(ethernet, {
      async connectTcp(session) {
        const pipes = Promise.withResolvers<PromiseSettledResult<void>[]>();
        outbound.push({ target: session.target, signal: session.signal, pipes: pipes.promise });
        // The `createNetwork` JSDoc recipe, verbatim apart from recording
        // how each pipe settled.
        const socket = createConnection({
          host: session.target.hostname,
          port: session.target.port,
          signal: session.signal,
          allowHalfOpen: true,
        });
        void pipes.promise.catch(() => {});
        await once(socket, "connect").catch((error) => {
          pipes.reject(error);
          throw error;
        });
        const streams = Duplex.toWeb(socket);
        const piped = [
          session.readable.pipeTo(streams.writable as WritableStream<Uint8Array>),
          (streams.readable as ReadableStream<Uint8Array>).pipeTo(session.writable),
        ];
        pipes.resolve(Promise.allSettled(piped));
        await Promise.all(piped);
        if (lingering.has(session.target.port) && !session.signal.aborted)
          await once(session.signal, "abort");
      },
      resolveDns: resolve4,
    });
    const guests: TestGuest[] = [];
    async function spawn(extra_devices: readonly Device[] = []) {
      const agent = guestAgent();
      const attachment = network.attach(agent);
      const { machine, guest: system } = await boot_system(
        [
          attachment,
          consoleDevice(closed_input(), console_output()),
          entropyDevice(),
          ...extra_devices,
        ],
        agent,
      );
      const guest: TestGuest = { ...system, machine, network: attachment };
      guests.push(guest);
      await guest.fs.writeFile("/tmp/network-test", network_test);
      await guest.fs.chmod("/tmp/network-test", 0o755);
      await guest.fs.writeFile("/tmp/user-trap", user_trap);
      await guest.fs.chmod("/tmp/user-trap", 0o755);
      return guest;
    }

    try {
      await fn(t, {
        network,
        outbound,
        lingering,
        spawn,
      });
    } finally {
      network.close();
      for (const guest of guests) guest.machine.close();
      await Promise.all(guests.map((guest) => guest.machine.closed));
    }
  });
}
