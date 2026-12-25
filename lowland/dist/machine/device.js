// SPDX-License-Identifier: MIT
import { machinePlugin } from "./plugin.js";
const bus_device = Symbol("bus device");
/** Builds the public handle for a device, merging in its device-specific API. */
export function public_handle(device, api) {
    const plugin = {
        configure(setup) {
            setup.devices.add(handle);
        },
    };
    const handle = Object.freeze({
        ...api,
        closed: device.closed,
        [bus_device]: device,
        [machinePlugin]: () => plugin,
    });
    return handle;
}
export function device_of(handle) {
    return handle[bus_device];
}
