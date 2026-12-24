// SPDX-License-Identifier: MIT
import { dispose } from "../internal/disposal.js";
export const EthernetType = { IPv4: 0x0800, ARP: 0x0806 };
export const IpProtocol = { ICMP: 1, TCP: 6, UDP: 17 };
export const BROADCAST_MAC = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
export const BROADCAST_IP = 0xffffffff;
/** Parses a dotted-quad IPv4 address into an unsigned 32-bit number. */
export function ipv4Number(address) {
    const parts = address.split(".");
    if (parts.length !== 4)
        throw new TypeError(`invalid IPv4 address: ${address}`);
    let result = 0;
    for (const part of parts) {
        const byte = Number(part);
        if (!Number.isInteger(byte) || byte < 0 || byte > 255 || String(byte) !== part) {
            throw new TypeError(`invalid IPv4 address: ${address}`);
        }
        result = (result << 8) | byte;
    }
    return result >>> 0;
}
export function ipv4String(address) {
    return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join(".");
}
/** Parses `a.b.c.d/n`. */
export function parseCidr(cidr) {
    const [address, prefix, ...rest] = cidr.split("/");
    const prefixLength = Number(prefix);
    if (rest.length !== 0 ||
        address === undefined ||
        !Number.isInteger(prefixLength) ||
        prefixLength < 0 ||
        prefixLength > 32 ||
        String(prefixLength) !== prefix) {
        throw new TypeError(`invalid IPv4 CIDR: ${cidr}`);
    }
    const ip = ipv4Number(address);
    const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
    return { ip, prefixLength, mask };
}
export function macEqual(a, b) {
    for (let index = 0; index < 6; index++)
        if (a[index] !== b[index])
            return false;
    return true;
}
export function validPort(port) {
    return Number.isInteger(port) && port > 0 && port <= 65535;
}
/** Allocates ephemeral ports round-robin from the IANA dynamic range. */
export class PortAllocator {
    next = 49152 + Math.floor(Math.random() * (65536 - 49152));
    allocate(inUse) {
        for (let attempts = 0; attempts < 65536 - 49152; attempts++) {
            const port = this.next;
            this.next = port === 65535 ? 49152 : port + 1;
            if (!inUse(port))
                return port;
        }
        throw new Error("no network ports available");
    }
}
/** Runs `abort` when `signal` aborts, until the returned function is called. */
export function onAbort(signal, abort) {
    if (signal.aborted) {
        abort();
        return () => { };
    }
    signal.addEventListener("abort", abort, { once: true });
    return () => signal.removeEventListener("abort", abort);
}
/** Disposing a binding twice must not remove a later binding of the same handler. */
export function binding(unbind) {
    let active = true;
    function close() {
        if (!active)
            return;
        active = false;
        unbind();
    }
    return { close, [dispose]: close };
}
