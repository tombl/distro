// SPDX-License-Identifier: MIT

import type { BusDevice } from "../virtio/device.ts";
import { machinePlugin, type MachinePlugin, type MachinePluginProvider } from "./plugin.ts";

const bus_device = Symbol("bus device");

/** A device that can be attached to a machine. */
export interface Device extends MachinePluginProvider {
  /** Settles after the device has stopped and released its backend. */
  readonly closed: Promise<void>;
  readonly [bus_device]: BusDevice;
}

/** Builds the public handle for a device, merging in its device-specific API. */
export function public_handle<API extends object>(device: BusDevice, api: API): Device & API {
  const plugin: MachinePlugin = {
    configure(setup) {
      setup.devices.add(handle);
    },
  };
  const handle: Device & API = Object.freeze({
    ...api,
    closed: device.closed,
    [bus_device]: device,
    [machinePlugin]: () => plugin,
  });
  return handle;
}

export function device_of(handle: Device): BusDevice {
  return handle[bus_device];
}
