// SPDX-License-Identifier: MIT

import { Struct, U16LE, U32LE } from "../bytes/index.ts";
import { type Device, public_handle } from "../machine/device.ts";
import { VirtioDevice } from "../virtio/device.ts";
import type { Virtqueue } from "../virtio/queue.ts";
import { RxQueue } from "../virtio/rx.ts";
import {
  ABS_MAX,
  ABS_MT_POSITION_X,
  ABS_MT_POSITION_Y,
  ABS_MT_SLOT,
  ABS_MT_TRACKING_ID,
  ABS_X,
  ABS_Y,
  BTN_TOUCH,
  EV_ABS,
  EV_KEY,
  EV_REL,
  EV_REP,
  EV_SYN,
  INPUT_PROP_DIRECT,
  REL_HWHEEL,
  REL_HWHEEL_HI_RES,
  REL_WHEEL,
  REL_WHEEL_HI_RES,
  TOUCH_SLOTS,
  buttons,
  keys,
} from "./input_codes.ts";

const Select = {
  ID_NAME: 0x01,
  PROP_BITS: 0x10,
  EV_BITS: 0x11,
  ABS_INFO: 0x12,
} as const;

/** Offset of the answer in the config space, after select, subsel and size. */
const ANSWER = 8;

class InputEvent extends Struct({ type: U16LE, code: U16LE, value: U32LE }) {}
class AbsInfo extends Struct({ min: U32LE, max: U32LE, fuzz: U32LE, flat: U32LE, res: U32LE }) {}

/** One evdev event: its type, code and value. */
export type EvdevEvent = readonly [type: number, code: number, value: number];

interface Capabilities {
  name: string;
  props?: readonly number[];
  /** The codes the device can send, by event type. */
  events: Record<number, readonly number[]>;
  /** The largest value of each absolute axis. Every axis starts at 0. */
  axes?: Record<number, number>;
}

const bitmap = (bits: readonly number[]) => {
  const bytes = new Uint8Array(Math.floor(Math.max(...bits) / 8) + 1);
  for (const bit of bits) bytes[bit >> 3]! |= 1 << (bit & 7);
  return bytes;
};

class VirtioInput extends VirtioDevice {
  readonly #capabilities: Capabilities;
  readonly #rx = new RxQueue();
  #pending: EvdevEvent[] = [];

  constructor(capabilities: Capabilities) {
    super({ id: 18, queues: 2, config: new Uint8Array(ANSWER + 128) });
    this.#capabilities = capabilities;
  }

  protected override config_written() {
    const answer = this.#answer(this.config[0]!, this.config[1]!);
    this.config[2] = answer.length;
    this.config.fill(0, ANSWER);
    this.config.set(answer, ANSWER);
  }

  #answer(select: number, subsel: number): Uint8Array {
    const { name, props, events, axes } = this.#capabilities;
    switch (select) {
      case Select.ID_NAME:
        return new TextEncoder().encode(name);
      case Select.PROP_BITS:
        if (props) return bitmap(props);
        break;
      case Select.EV_BITS:
        if (events[subsel]) return bitmap(events[subsel]);
        break;
      case Select.ABS_INFO: {
        const max = axes?.[subsel];
        if (max === undefined) break;
        const info = new Uint8Array(AbsInfo.size);
        new AbsInfo(info).max = max;
        return info;
      }
    }
    return new Uint8Array();
  }

  protected kick(vq: number, queue: Virtqueue) {
    if (vq === 0) {
      this.#rx.post(queue);
      this.#flush();
      return;
    }
    // Status such as keyboard LEDs, which a browser cannot set.
    for (const chain of queue) chain.release(0);
  }

  protected override reset() {
    this.#rx.reset();
    this.#pending = [];
  }

  protected override stop() {
    this.#rx.close();
  }

  /** Sends one report: events that happened together. */
  send(events: readonly EvdevEvent[]) {
    if (this.stopped || events.length === 0) return;
    this.#pending.push(...events, [EV_SYN, 0, 0]);
    this.#flush();
  }

  #flush() {
    while (this.#pending.length > 0) {
      const [type, code, value] = this.#pending[0]!;
      const sent = this.#rx.deliver((chain) => {
        const [buffer] = chain;
        const event = new InputEvent(buffer!.array);
        event.type = type;
        event.code = code;
        event.value = value;
        return InputEvent.size;
      });
      if (!sent) return;
      this.#pending.shift();
    }
  }
}

export interface InputDevice extends Device {
  /** Sends events that happened together, as one evdev report. */
  send(events: readonly EvdevEvent[]): void;
}

function input_device(capabilities: Capabilities): InputDevice {
  const device = new VirtioInput(capabilities);
  return public_handle(device, {
    send: (events: readonly EvdevEvent[]) => device.send(events),
  });
}

/** A keyboard, a mouse and a touchscreen, to attach to one machine. */
export interface InputDevices {
  keyboard: InputDevice;
  pointer: InputDevice;
  touch: InputDevice;
}

export function inputDevices(): InputDevices {
  return {
    keyboard: input_device({
      name: "Lowland keyboard",
      events: { [EV_KEY]: Object.values(keys), [EV_REP]: [0] },
    }),
    // Absolute, like a VM's tablet: the guest's pointer is the host's pointer.
    pointer: input_device({
      name: "Lowland pointer",
      events: {
        [EV_KEY]: buttons,
        [EV_REL]: [REL_HWHEEL, REL_WHEEL, REL_WHEEL_HI_RES, REL_HWHEEL_HI_RES],
        [EV_ABS]: [ABS_X, ABS_Y],
      },
      axes: { [ABS_X]: ABS_MAX, [ABS_Y]: ABS_MAX },
    }),
    touch: input_device({
      name: "Lowland touchscreen",
      props: [INPUT_PROP_DIRECT],
      events: {
        [EV_KEY]: [BTN_TOUCH],
        [EV_ABS]: [
          ABS_X,
          ABS_Y,
          ABS_MT_SLOT,
          ABS_MT_POSITION_X,
          ABS_MT_POSITION_Y,
          ABS_MT_TRACKING_ID,
        ],
      },
      axes: {
        [ABS_X]: ABS_MAX,
        [ABS_Y]: ABS_MAX,
        [ABS_MT_SLOT]: TOUCH_SLOTS - 1,
        [ABS_MT_POSITION_X]: ABS_MAX,
        [ABS_MT_POSITION_Y]: ABS_MAX,
        [ABS_MT_TRACKING_ID]: 0xffff,
      },
    }),
  };
}
