// SPDX-License-Identifier: MIT
import { FixedArray, Struct, U16BE, U8 } from "../bytes/index.js";
import { guest_receivers, large_peers, large_receivers, } from "../internal/ethernet.js";
import { tcp_segments } from "../internal/offload.js";
import { dispose } from "../internal/disposal.js";
export const Mac = FixedArray(U8, 6);
export class EthernetHeader extends Struct({
    destination: Mac,
    source: Mac,
    type: U16BE,
}) {
}
// A 48-bit address fits exactly in a number. Read it straight out of the
// frame so forwarding doesn't have to allocate arrays or format strings.
export function mac_key(bytes, offset = 0) {
    let key = 0;
    for (let i = 0; i < 6; i++)
        key = key * 256 + bytes[offset + i];
    return key;
}
async function flood_copy(recipient, frame, source) {
    try {
        await recipient.receive(frame.slice(), source);
    }
    catch {
        // A port can throw or reject. Only its own copy is lost.
    }
}
/** A small learning Ethernet switch. Unknown and multicast frames are flooded. */
export function ethernetNetwork() {
    const ports = new Set();
    const learned = new Map();
    let closed = false;
    function addPort(receive) {
        if (closed)
            throw new Error("cannot add a port to a closed Ethernet network");
        const port = { receive, lifetime: new AbortController() };
        const source = port.lifetime.signal;
        ports.add(port);
        const host = large_receivers.has(receive);
        if (host || guest_receivers.has(receive))
            large_peers.add(source);
        async function send(frame, segment_size) {
            if (closed)
                return;
            if (source.aborted)
                throw new Error("cannot send from a closed Ethernet port");
            if (frame.byteLength < EthernetHeader.size) {
                throw new Error("Ethernet frame is shorter than its header");
            }
            learned.set(mac_key(frame, 6), port);
            const multicast = (frame[0] & 1) !== 0;
            const destination = multicast ? undefined : learned.get(mac_key(frame));
            if (segment_size !== undefined) {
                const accepts_large = destination &&
                    (large_receivers.has(destination.receive) ||
                        (host && guest_receivers.has(destination.receive)));
                if (!accepts_large) {
                    for (const segment of tcp_segments(frame, segment_size))
                        await send(segment);
                    return;
                }
            }
            if (destination) {
                if (destination === port || destination.lifetime.signal.aborted)
                    return;
                await destination.receive(frame.slice(), source, segment_size);
                return;
            }
            // One stalled port must not hold up a flood to the others.
            for (const recipient of [...ports]) {
                if (recipient !== port)
                    void flood_copy(recipient, frame, source);
            }
        }
        return {
            send: (frame) => send(frame),
            sendLarge: send,
            close() {
                if (source.aborted)
                    return;
                ports.delete(port);
                for (const [mac, owner] of learned) {
                    if (owner === port)
                        learned.delete(mac);
                }
                port.lifetime.abort();
            },
        };
    }
    function close() {
        if (closed)
            return;
        closed = true;
        const closing = [...ports];
        ports.clear();
        learned.clear();
        for (const port of closing)
            port.lifetime.abort();
    }
    return { addPort, close, [dispose]: close };
}
