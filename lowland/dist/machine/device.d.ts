import type { BusDevice } from "../virtio/device.ts";
import { type MachinePluginProvider } from "./plugin.ts";
declare const bus_device: unique symbol;
/** A device that can be attached to a machine. */
export interface Device extends MachinePluginProvider {
    /** Settles after the device has stopped and released its backend. */
    readonly closed: Promise<void>;
    readonly [bus_device]: BusDevice;
}
/** Builds the public handle for a device, merging in its device-specific API. */
export declare function public_handle<API extends object>(device: BusDevice, api: API): Device & API;
export declare function device_of(handle: Device): BusDevice;
export {};
