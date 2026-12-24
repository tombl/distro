// SPDX-License-Identifier: MIT
/// <reference lib="esnext.disposable" preserve="true" />
/**
 * Receivers that take the frames `sendLarge` describes as they are. A wrapper
 * that passes its own receiver to `addPort` gets ordinary frames instead.
 */
export const large_receivers = new WeakSet();
/** NICs take only host-generated TCP, whose header layout is known. */
export const guest_receivers = new WeakSet();
export const large_peers = new WeakSet();
/** Copies an explicit address or generates a locally administered unicast MAC. */
export function device_mac(address) {
    if (address !== undefined) {
        if (address.length !== 6 ||
            !address.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
            throw new TypeError("invalid MAC address");
        }
        return [...address];
    }
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    bytes[0] = (bytes[0] & 0xfc) | 0x02;
    return Array.from(bytes);
}
