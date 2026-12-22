// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine, type Machine } from "../../src/machine/index.ts";
import { configure_machine, run_machine_booted } from "../../src/machine/plugin-internal.ts";
import { bootConsole, type MachinePlugin, type MachineSetup } from "../../src/machine/plugin.ts";
import { public_handle } from "../../src/machine/virtio/device.ts";
import { close_device, TestDevice } from "./virtio-fixture.ts";

function machine_stub(): Machine {
  const exited = Promise.resolve({ reason: "kill" } as const);
  return {
    memory: {} as WebAssembly.Memory,
    exited,
    rebooting: false,
    nextBoot: Promise.resolve(),
    kill() {},
    [Symbol.asyncDispose]: async () => {},
  };
}

test("plugins configure a machine in array order", async () => {
  const first = new TestDevice({ id: 1 }).handle;
  const second = new TestDevice({ id: 2 }).handle;
  const calls: string[] = [];
  const plugin: MachinePlugin = {
    configure(setup) {
      calls.push("plugin");
      setup.args.add("plugin=one", "plugin=two");
      setup.devices.add(first);
    },
  };
  const custom = {
    count: 0,
    configure(setup: MachineSetup) {
      this.count++;
      calls.push("custom");
      setup.devices.add(second);
    },
  };

  const configured = await configure_machine(["caller=first"], [plugin, custom]);

  assert.equal(custom.count, 1);
  assert.deepEqual(calls, ["plugin", "custom"]);
  assert.deepEqual(configured.args, ["caller=first", "plugin=one", "plugin=two"]);
  assert.deepEqual(configured.devices, [first, second]);
});

test("boot console output attaches during configuration", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
    },
  });
  const received = Promise.withResolvers<Uint8Array>();
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      received.resolve(chunk);
    },
  });

  await configure_machine([], [bootConsole(output)], stream);
  controller.enqueue(new Uint8Array([1, 2, 3]));

  assert.deepEqual(await received.promise, new Uint8Array([1, 2, 3]));
  controller.close();
});

test("a failed configuration releases the boot console output", async () => {
  const output = new WritableStream<Uint8Array>();
  const failure = new Error("configuration failed");

  await assert.rejects(
    bootMachine({
      cpus: 1,
      plugins: [
        bootConsole(output),
        {
          configure() {
            throw failure;
          },
        },
      ],
    }),
    (error) => error === failure,
  );
  await new Promise((resolve) => setTimeout(resolve));

  const writer = output.getWriter();
  writer.releaseLock();
});

test("a failed configuration keeps its error when the boot console was cancelled", async () => {
  const failure = new Error("configuration failed");

  await assert.rejects(
    bootMachine({
      cpus: 1,
      plugins: [
        {
          async configure(setup) {
            await setup.bootConsole.cancel();
          },
        },
        {
          configure() {
            throw failure;
          },
        },
      ],
    }),
    (error) => error === failure,
  );
});

test("virtio devices provide plugins without changing their device API", async () => {
  const device = public_handle(new TestDevice(), { capability: "available" as const });

  const configured = await configure_machine([], [device]);

  assert.equal(device.capability, "available");
  assert.deepEqual(configured.devices, [device]);
});

test("configuration failure closes devices already contributed", async () => {
  let closes = 0;
  const device = new TestDevice({
    close() {
      closes += 1;
    },
  });
  const failure = new Error("configuration failed");

  await assert.rejects(
    configure_machine(
      [],
      [
        device.handle,
        {
          configure() {
            throw failure;
          },
        },
      ],
    ),
    (error) => error === failure,
  );
  assert.equal(closes, 1);
  await device.handle.closed;
});

test("a failure closes later devices without configuring later plugins", async () => {
  const failure = new Error("configuration failed");
  let closes = 0;
  const device = new TestDevice({
    close() {
      closes++;
      throw new Error("cleanup failed");
    },
  }).handle;
  let configured = false;
  await assert.rejects(
    bootMachine({
      cpus: 1,
      plugins: [
        {
          configure() {
            throw failure;
          },
        },
        {
          configure() {
            configured = true;
          },
        },
        device,
      ],
    }),
    (error) => error === failure,
  );
  assert.equal(configured, false);
  assert.equal(closes, 1);
  await assert.rejects(device.closed, /cleanup failed/);
});

test("an invalid boot option releases supplied devices", async () => {
  let closes = 0;
  const device = new TestDevice({
    close() {
      closes++;
    },
  }).handle;
  await assert.rejects(
    bootMachine({ cpus: 1, plugins: [device], reboot: "bad" as "exit" }),
    /reboot must be/,
  );
  assert.equal(closes, 1);
  await device.closed;
});

test("initramfs archives concatenate in plugin order on 4-byte boundaries", async () => {
  const configured = await configure_machine(
    [],
    [
      { configure: (setup) => setup.initramfs.add(new Uint8Array([1, 2, 3, 4, 5])) },
      {
        configure(setup) {
          setup.initramfs.add(Promise.resolve(new Uint8Array([6, 7])));
          setup.initramfs.add(new Uint16Array([0x0908]));
        },
      },
    ],
  );

  assert.deepEqual(
    configured.initramfs,
    new Uint8Array([1, 2, 3, 4, 5, 0, 0, 0, 6, 7, 0, 0, 8, 9]),
  );
});

test("initramfs archives larger than the limit fail before allocating", async () => {
  // Only the length is read before the limit check, so nothing is allocated.
  const huge = {
    buffer: new ArrayBuffer(0),
    byteOffset: 0,
    byteLength: 2 ** 30,
  } as ArrayBufferView;
  await assert.rejects(
    configure_machine(
      [],
      [
        {
          configure(setup) {
            setup.initramfs.add(huge);
            setup.initramfs.add(new Uint8Array(1));
          },
        },
      ],
    ),
    { name: "RangeError", message: /more than the \d+-byte limit/ },
  );
});

test("a machine without archives has an empty initramfs", async () => {
  const configured = await configure_machine([], []);

  assert.equal(configured.initramfs.byteLength, 0);
});

test("a rejected initramfs archive fails configuration and closes devices", async () => {
  let closes = 0;
  const device = new TestDevice({
    close() {
      closes += 1;
    },
  });
  const failure = new Error("archive failed to load");

  await assert.rejects(
    configure_machine(
      [],
      [
        device.handle,
        { configure: (setup) => setup.initramfs.add(Promise.reject(failure)) },
        { configure: () => new Promise((resolve) => setTimeout(resolve, 10)) },
      ],
    ),
    (error) => error === failure,
  );
  assert.equal(closes, 1);
  await device.handle.closed;
});

test("virtio devices expose their generic lifecycle", async () => {
  const device = new TestDevice().handle;
  let settled = false;
  void device.closed.then(() => {
    settled = true;
  });

  await Promise.resolve();
  assert.equal(settled, false);
  void close_device(device);
  await device.closed;
  assert.equal(settled, true);
});

test("booted hooks finish in plugin order", async () => {
  const calls: string[] = [];
  const first = Promise.withResolvers<void>();
  const plugins: MachinePlugin[] = [
    {
      configure() {},
      async booted() {
        calls.push("first started");
        await first.promise;
        calls.push("first finished");
      },
    },
    {
      configure() {},
      booted() {
        calls.push("second");
      },
    },
  ];

  const booted = run_machine_booted(plugins, machine_stub());
  await Promise.resolve();
  assert.deepEqual(calls, ["first started"]);
  first.resolve();
  await booted;
  assert.deepEqual(calls, ["first started", "first finished", "second"]);
});

test("failed setup aborts plugin work before rejecting with the original error", async () => {
  const failure = new Error("setup failed");
  const events = new EventTarget();
  let calls = 0;
  let reason: unknown;
  await assert.rejects(
    configure_machine(
      [],
      [
        {
          configure({ signal }) {
            events.addEventListener("sample", () => calls++, { signal });
            signal.addEventListener("abort", () => {
              reason = signal.reason;
            });
            events.dispatchEvent(new Event("sample"));
          },
        },
        {
          configure() {
            throw failure;
          },
        },
      ],
    ),
    (error) => error === failure,
  );
  events.dispatchEvent(new Event("sample"));
  assert.equal(calls, 1);
  assert.equal(reason, failure);
});
