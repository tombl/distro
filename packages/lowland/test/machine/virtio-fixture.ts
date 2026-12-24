// SPDX-License-Identifier: MIT

import { VirtioBus } from "../../src/machine/bus.ts";
import {
  virtioDevice,
  type VirtioContext,
  type VirtioDevice,
  type VirtioDriver,
} from "../../src/virtio/device.ts";

export interface TestDeviceOptions extends Pick<VirtioDriver, "config" | "reset" | "close"> {
  id?: number;
  queues?: readonly ((
    queue: Parameters<VirtioDriver["kick"]>[1],
    signal: AbortSignal,
  ) => void | PromiseLike<void>)[];
  /** Runs as the device starts closing. */
  stop?(): void;
}

/** A device whose behavior is supplied by the test. */
export function test_device({ id = 1, queues = [], stop, ...driver }: TestDeviceOptions) {
  let context!: VirtioContext;
  const device = virtioDevice((given) => {
    context = given;
    if (stop) context.signal.addEventListener("abort", stop);
    return {
      ...driver,
      id,
      queues: queues.length,
      kick: (index, queue, signal) => queues[index]!(queue, signal),
    };
  });
  return {
    ...device,
    set_config(config: Uint8Array) {
      driver.config!.set(config);
      context.updateConfig();
    },
  };
}

// Acknowledges `reset_device`. Tests see only their devices' own interrupts.
const RESET_IRQ = 0xffff;

/**
 * A ring with its event structures at the end of memory. The driver's stays
 * zero: it wants every interrupt. Tests notify whether or not they are asked.
 */
export function queue_layout(memory: WebAssembly.Memory, size: number, descriptors = 0) {
  const events = memory.buffer.byteLength - 8;
  return { size, descriptors, driver_event: events, device_event: events + 4 };
}

export function attach_devices({
  devices,
  trigger_irq,
  ...context
}: {
  memory: WebAssembly.Memory;
  devices: readonly VirtioDevice[];
  trigger_irq: (irq: number) => void;
  on_error: (error: unknown) => void;
}) {
  const imports = new VirtioBus(devices).attach({
    ...context,
    trigger_irq: (irq) => irq !== RESET_IRQ && trigger_irq(irq),
  });
  return {
    ...imports,
    enable_vring(dev: number, vq: number, size: number, desc_addr: number, irq: number) {
      const layout = queue_layout(context.memory, size, desc_addr);
      const { driver_event, device_event } = layout;
      imports.enable_vring(dev, vq, size, desc_addr, driver_event, device_event, irq);
    },
  };
}

/**
 * Resets the only device as Linux does, waiting for the acknowledgement that
 * its memory is free again. `ack` is the address of a spare word.
 */
export async function reset_device(
  imports: ReturnType<typeof attach_devices>,
  memory: WebAssembly.Memory,
  ack: number,
) {
  const word = new Int32Array(memory.buffer, ack, 1);
  word[0] = 0;
  imports.reset(0, ack, RESET_IRQ);
  for (let i = 0; i < 1000 && Atomics.load(word, 0) === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  if (Atomics.load(word, 0) !== 1) throw new Error("the device never acknowledged its reset");
}

export function close_device(device: VirtioDevice) {
  return device.virtio.close();
}
