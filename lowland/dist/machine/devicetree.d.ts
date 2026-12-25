/** A node in the device tree: nested nodes with scalar or byte-array properties as leaves. */
export interface DeviceTreeNode {
    [key: string]: DeviceTreeNode | DeviceTreeProperty;
}
type DeviceTreeProperty = string | number | bigint | readonly number[] | Uint8Array | undefined;
export declare function generate_devicetree(tree: DeviceTreeNode): Uint8Array<ArrayBuffer>;
export {};
