import { bootMachine, type Device, type Machine } from "../../src/machine/index.ts";
import { consoleDevice, entropyDevice } from "../../src/devices/index.ts";
import { type Guest, guestAgent } from "../../src/guest/index.ts";
import { test, type TestContext } from "node:test";
import { mountRoot, rootDevice } from "./system.ts";
import { memory_zero, network_test, user_trap } from "./assets.ts";
import { closed_input, console_output } from "./helpers.ts";

export interface TestFixture {
  spawn(devices?: readonly Device[]): Promise<TestGuest>;
}

export interface TestGuest extends Guest {
  readonly machine: Machine;
}

export function guest_test(
  name: string,
  fn: (t: TestContext, fixture: TestFixture) => Promise<void>,
) {
  test(name, async (t) => {
    const guests: Machine[] = [];
    async function spawn(extra_devices: readonly Device[] = []) {
      const agent = guestAgent();
      const machine = await bootMachine({
        cpus: 1,
        devices: [
          rootDevice(),
          ...extra_devices,
          agent,
          consoleDevice(closed_input(), console_output()),
          entropyDevice(),
        ],
      });
      guests.push(machine);
      const guest = await agent.init(machine);
      await mountRoot(guest);
      await guest.fs.writeFile("/tmp/user-trap", user_trap);
      await guest.fs.chmod("/tmp/user-trap", 0o755);
      await guest.fs.writeFile("/tmp/memory-zero", memory_zero);
      await guest.fs.chmod("/tmp/memory-zero", 0o755);
      return Object.assign(guest, { machine });
    }

    try {
      await fn(t, { spawn });
    } finally {
      await Promise.all(guests.map((machine) => machine[Symbol.asyncDispose]()));
    }
  });
}
