import type { DeviceTreeNode } from "./devicetree.ts";
import type { Imports } from "./wasm.ts";
import { type Device } from "./device.ts";
/** A machine's virtio devices, in device-tree order. */
export declare class VirtioBus {
    #private;
    constructor(devices: readonly Device[]);
    /** The `virtio{i}` device-tree nodes, keyed by node name. */
    describe(): Record<string, DeviceTreeNode>;
    /** Connects every device to the kernel. Returns the `virtio` import table. */
    attach({ memory, trigger_irq, on_error, }: {
        memory: WebAssembly.Memory;
        trigger_irq: (irq: number) => void;
        on_error: (error: unknown) => void;
    }): Imports["virtio"];
    /** Shuts every device down, rejecting with the first failure. */
    close(): Promise<void>;
}
