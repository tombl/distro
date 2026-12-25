import { ethernetDevice, ethernetNetwork, } from "../devices/net.js";
import { machinePlugin, } from "../machine/plugin.js";
import { Bytes, FixedArray, Struct, U16BE, U32BE, U8 } from "../bytes/index.js";
import { wait_for_agent } from "../guest/agent.js";
const GATEWAY_ADDRESS = "192.0.2.1";
const GATEWAY_IP = ipv4_number(GATEWAY_ADDRESS);
const GATEWAY_MAC = [0x02, 0, 0, 0, 0, 1];
const TCP_MSS = 1200;
const TCP_RECEIVE_WINDOW = 0xffff;
const TCP_TIMEOUT_MS = 30_000;
/** Host-facing UDP streams retain at most this many datagrams, then tail-drop. */
const UDP_READABLE_QUEUE_CAP = 64;
const ETHERNET_MTU = 1500;
const IP_REASSEMBLY_TIMEOUT_MS = 60_000;
const MAX_IP_REASSEMBLIES = 64;
const MAX_IP_FRAGMENTS = 64;
const networked_agents = new WeakSet();
const EthernetType = { IPv4: 0x0800, ARP: 0x0806 };
const IpProtocol = { ICMP: 1, TCP: 6, UDP: 17 };
const TcpFlag = { FIN: 0x01, SYN: 0x02, RST: 0x04, PSH: 0x08, ACK: 0x10 };
const Mac = FixedArray(U8, 6);
class EthernetHeader extends Struct({
    destination: Mac,
    source: Mac,
    type: U16BE,
}) {
}
class ArpPacket extends Struct({
    hardware_type: U16BE,
    protocol_type: U16BE,
    hardware_length: U8,
    protocol_length: U8,
    operation: U16BE,
    sender_mac: Mac,
    sender_ip: U32BE,
    target_mac: Mac,
    target_ip: U32BE,
}) {
}
class Ipv4Header extends Struct({
    version_and_header_length: U8,
    type_of_service: U8,
    total_length: U16BE,
    identification: U16BE,
    flags_and_fragment_offset: U16BE,
    time_to_live: U8,
    protocol: U8,
    header_checksum: U16BE,
    source: U32BE,
    destination: U32BE,
}) {
}
const MAX_IP_PAYLOAD = 0xffff - Ipv4Header.size;
const IP_FRAGMENT_PAYLOAD = Math.floor((ETHERNET_MTU - Ipv4Header.size) / 8) * 8;
class TcpHeader extends Struct({
    source_port: U16BE,
    destination_port: U16BE,
    sequence: U32BE,
    acknowledgement: U32BE,
    data_offset: U8,
    flags: U8,
    window: U16BE,
    header_checksum: U16BE,
    urgent_pointer: U16BE,
}) {
}
class TcpPseudoHeader extends Struct({
    source: U32BE,
    destination: U32BE,
    zero: U8,
    protocol: U8,
    length: U16BE,
}) {
}
class UdpHeader extends Struct({
    source_port: U16BE,
    destination_port: U16BE,
    length: U16BE,
    header_checksum: U16BE,
}) {
}
class DnsHeader extends Struct({
    id: U16BE,
    flags: U16BE,
    question_count: U16BE,
    answer_count: U16BE,
    authority_count: U16BE,
    additional_count: U16BE,
}) {
}
class DnsQuestionFooter extends Struct({ type: U16BE, klass: U16BE }) {
}
class DnsIpv4Answer extends Struct({
    name: U16BE,
    type: U16BE,
    klass: U16BE,
    ttl: U32BE,
    length: U16BE,
    address: U32BE,
}) {
}
async function configure_guest_network(agent, address, gateway) {
    const deadline = performance.now() + 10_000;
    let failure;
    while (performance.now() < deadline) {
        try {
            await agent.fs.stat("/sys/class/net/eth0");
            failure = undefined;
            break;
        }
        catch (error) {
            failure = error;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    }
    if (failure)
        throw new Error("guest network device did not appear", { cause: failure });
    const result = await agent.run([
        "/bin/sh",
        "-c",
        [
            "/sbin/ifconfig lo up",
            `/sbin/ifconfig eth0 ${address} netmask 255.255.255.0 up`,
            `/sbin/route add default gw ${gateway} eth0`,
        ].join(" && "),
    ]);
    if (!result.status.success) {
        const decoder = new TextDecoder();
        const output = `${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`.trim();
        throw new Error(`guest network configuration failed (${result.status.code})${output ? `: ${output}` : ""}`);
    }
}
const do_attach_guest = Symbol("attach guest to network");
function ipv4_number(address) {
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
function ipv4_string(address) {
    return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join(".");
}
function checksum(...parts) {
    let sum = 0;
    let high;
    for (const part of parts) {
        for (const byte of part) {
            if (high === undefined)
                high = byte;
            else {
                sum += (high << 8) | byte;
                high = undefined;
            }
        }
    }
    if (high !== undefined)
        sum += high << 8;
    while (sum >>> 16)
        sum = (sum & 0xffff) + (sum >>> 16);
    return ~sum & 0xffff;
}
function sequence_add(sequence, amount) {
    return (sequence + amount) >>> 0;
}
function random_sequence() {
    return crypto.getRandomValues(new Uint32Array(1))[0];
}
function valid_port(port) {
    return Number.isInteger(port) && port > 0 && port <= 65535;
}
function tcp_key(guest_ip, guest_port, peer_ip, peer_port) {
    return `${guest_ip}:${guest_port}:${peer_ip}:${peer_port}`;
}
function udp_key(guest_ip, guest_port, host_port) {
    return `${guest_ip}:${guest_port}:${host_port}`;
}
function parse_ip(frame) {
    if (frame.byteLength < EthernetHeader.size + Ipv4Header.size)
        return;
    if (new EthernetHeader(frame).type !== EthernetType.IPv4)
        return;
    const bytes = frame.subarray(EthernetHeader.size);
    const header = new Ipv4Header(bytes);
    const header_length = (header.version_and_header_length & 0x0f) * 4;
    if (header.version_and_header_length >>> 4 !== 4 ||
        header_length < Ipv4Header.size ||
        header_length > bytes.byteLength)
        return;
    if (header.total_length < header_length || header.total_length > bytes.byteLength)
        return;
    const payload = bytes.subarray(header_length, header.total_length);
    const offset = (header.flags_and_fragment_offset & 0x1fff) * 8;
    const more_fragments = (header.flags_and_fragment_offset & 0x2000) !== 0;
    if ((offset !== 0 || more_fragments) && payload.byteLength === 0)
        return;
    if (more_fragments && payload.byteLength % 8 !== 0)
        return;
    if (offset + payload.byteLength > MAX_IP_PAYLOAD)
        return;
    return {
        source: header.source,
        destination: header.destination,
        protocol: header.protocol,
        payload,
        identification: header.identification,
        header_length,
        offset,
        more_fragments,
    };
}
function parse_tcp(payload) {
    if (payload.byteLength < TcpHeader.size)
        return;
    const header = new TcpHeader(payload);
    const header_length = (header.data_offset >>> 4) * 4;
    if (header_length < TcpHeader.size || header_length > payload.byteLength)
        return;
    return {
        source_port: header.source_port,
        destination_port: header.destination_port,
        sequence: header.sequence,
        acknowledgement: header.acknowledgement,
        flags: header.flags,
        window: header.window,
        payload: payload.subarray(header_length),
    };
}
function parse_udp(payload) {
    if (payload.byteLength < UdpHeader.size)
        return;
    const header = new UdpHeader(payload);
    if (header.length < UdpHeader.size || header.length > payload.byteLength)
        return;
    return {
        source_port: header.source_port,
        destination_port: header.destination_port,
        payload: payload.subarray(UdpHeader.size, header.length),
    };
}
function decode_dns_name(packet, offset) {
    const labels = [];
    for (;;) {
        const length = packet[offset++];
        if (length === undefined)
            throw new Error("truncated DNS name");
        if (length === 0)
            break;
        if ((length & 0xc0) !== 0 || offset + length > packet.byteLength) {
            throw new Error("unsupported DNS name");
        }
        labels.push(new TextDecoder().decode(packet.subarray(offset, offset + length)));
        offset += length;
    }
    return { hostname: labels.join("."), end: offset };
}
function dns_response(query, addresses) {
    if (query.byteLength < DnsHeader.size)
        throw new Error("short DNS query");
    const input = new DnsHeader(query);
    if (input.question_count !== 1)
        throw new Error("DNS query must have one question");
    const name = decode_dns_name(query, DnsHeader.size);
    if (name.end + DnsQuestionFooter.size > query.byteLength) {
        throw new Error("truncated DNS question");
    }
    const question_end = name.end + DnsQuestionFooter.size;
    const question = new DnsQuestionFooter(query.subarray(name.end));
    const answer_addresses = question.type === 1 && question.klass === 1 ? addresses : [];
    const result = new Bytes(question_end + answer_addresses.length * DnsIpv4Answer.size);
    const header = result.alloc(DnsHeader);
    result.append(query.subarray(DnsHeader.size, question_end));
    header.value = {
        id: input.id,
        flags: 0x8180,
        question_count: 1,
        answer_count: answer_addresses.length,
        authority_count: 0,
        additional_count: 0,
    };
    for (const address of answer_addresses) {
        result.alloc(DnsIpv4Answer).value = {
            name: 0xc00c,
            type: 1,
            klass: 1,
            ttl: 60,
            length: 4,
            address: ipv4_number(address),
        };
    }
    return result.array;
}
/**
 * Creates a private IPv4 network: an Ethernet switch in this process plus a
 * userspace TCP/IP endpoint at `192.0.2.1`. Attach every guest agent that
 * should be on the network; guests on the same network reach each other over
 * real TCP and UDP.
 *
 * Guest traffic beyond the subnet goes through the adapters: outbound TCP
 * is proxied with `connectTcp`, DNS is answered with `resolveDns`, and UDP
 * is delivered to the gateway only. The network is disposable — closing it
 * (or ending an `await using` scope) tears down every connection.
 *
 * @example Give guests internet access from Node
 * ```ts
 * import { createConnection } from "node:net";
 * import { resolve4 } from "node:dns/promises";
 * import { once } from "node:events";
 * import { Duplex } from "node:stream";
 *
 * const network = createNetwork({
 *   async connectTcp(session) {
 *     // Each direction closes independently, so keep the socket half-open
 *     // after the remote's FIN until the guest finishes sending too. Needs
 *     // Node 24.20 or 26.7: before them, a half-open Duplex.toWeb readable
 *     // never ends at the remote's FIN.
 *     const socket = createConnection({ host: session.target.hostname,
 *       port: session.target.port, signal: session.signal, allowHalfOpen: true });
 *     await once(socket, "connect");
 *     const streams = Duplex.toWeb(socket);
 *     await Promise.all([
 *       session.readable.pipeTo(streams.writable as WritableStream<Uint8Array>),
 *       (streams.readable as ReadableStream<Uint8Array>).pipeTo(session.writable),
 *     ]);
 *   },
 *   resolveDns: resolve4,
 * });
 *
 * const agent = guestAgent();
 * const attachment = network.attach(agent);
 * const machine = await bootMachine({
 *   cpus: 1,
 *   plugins: [agent, root, attachment],
 * });
 * // Guests can now reach whatever the host process can:
 * const process = await agent.exec(["wget", "-qO-", "http://example.com"]);
 * ```
 */
export function createNetwork({ connectTcp, resolveDns }) {
    const ethernet = ethernetNetwork();
    const attachments = new Map();
    const tcp_flows = new Map();
    // Outbound flows whose `connectTcp` callback is still running. A graceful
    // close removes the flow from `tcp_flows` while the callback may still be
    // flushing host resources, which detaching or closing must still reach.
    const tcp_sessions = new Set();
    const udp_flows = new Map();
    const ip_reassemblies = new Map();
    let next_address = 2;
    let next_port = 49152;
    let ip_identifier = 0;
    let closed = false;
    function allocate_port(in_use) {
        for (let attempts = 0; attempts < 65535 - 49152; attempts++) {
            const port = next_port;
            next_port = port === 65535 ? 49152 : port + 1;
            if (!in_use(port))
                return port;
        }
        throw new Error("no network ports available");
    }
    function ip_packet(destination_mac, source_ip, destination_ip, protocol, payload, identification, flags_and_fragment_offset) {
        const frame = new Bytes(EthernetHeader.size + Ipv4Header.size + payload.byteLength);
        frame.alloc(EthernetHeader).value = {
            destination: [...destination_mac],
            source: [...GATEWAY_MAC],
            type: EthernetType.IPv4,
        };
        const allocated = frame.alloc(Ipv4Header);
        allocated.value = {
            version_and_header_length: 0x45,
            type_of_service: 0,
            total_length: Ipv4Header.size + payload.byteLength,
            identification,
            flags_and_fragment_offset,
            time_to_live: 64,
            protocol,
            header_checksum: 0,
            source: source_ip,
            destination: destination_ip,
        };
        allocated.value.header_checksum = checksum(frame.array.subarray(EthernetHeader.size, EthernetHeader.size + Ipv4Header.size));
        frame.append(payload);
        return frame.array;
    }
    async function send_ip(destination_mac, source_ip, destination_ip, protocol, payload) {
        if (payload.byteLength > MAX_IP_PAYLOAD)
            throw new RangeError("IPv4 payload is too large");
        const identification = ip_identifier++ & 0xffff;
        if (payload.byteLength <= IP_FRAGMENT_PAYLOAD) {
            await gateway.send(ip_packet(destination_mac, source_ip, destination_ip, protocol, payload, identification, 0x4000));
            return;
        }
        for (let offset = 0; offset < payload.byteLength; offset += IP_FRAGMENT_PAYLOAD) {
            const end = Math.min(offset + IP_FRAGMENT_PAYLOAD, payload.byteLength);
            await gateway.send(ip_packet(destination_mac, source_ip, destination_ip, protocol, payload.subarray(offset, end), identification, (end < payload.byteLength ? 0x2000 : 0) | (offset / 8)));
        }
    }
    function tcp_segment(source_ip, destination_ip, source_port, destination_port, sequence, acknowledgement, flags, payload = new Uint8Array(), window = TCP_RECEIVE_WINDOW) {
        const pseudo = new Bytes(TcpPseudoHeader.size);
        pseudo.alloc(TcpPseudoHeader).value = {
            source: source_ip,
            destination: destination_ip,
            zero: 0,
            protocol: IpProtocol.TCP,
            length: TcpHeader.size + payload.byteLength,
        };
        const segment = new Bytes(TcpHeader.size + payload.byteLength);
        const header = segment.alloc(TcpHeader);
        header.value = {
            source_port,
            destination_port,
            sequence,
            acknowledgement,
            data_offset: 5 << 4,
            flags,
            window,
            header_checksum: 0,
            urgent_pointer: 0,
        };
        segment.append(payload);
        header.value.header_checksum = checksum(pseudo.array, segment.array);
        return segment.array;
    }
    function udp_datagram(source_port, destination_port, payload) {
        const datagram = new Bytes(UdpHeader.size + payload.byteLength);
        datagram.alloc(UdpHeader).value = {
            source_port,
            destination_port,
            length: UdpHeader.size + payload.byteLength,
            header_checksum: 0,
        };
        datagram.append(payload);
        return datagram.array;
    }
    async function send_tcp(flow, flags, payload = new Uint8Array()) {
        const window = tcp_receive_window(flow);
        const segment = tcp_segment(flow.peer_ip, flow.guest.ip, flow.peer_port, flow.guest_port, flow.send_sequence, flow.receive_sequence, flags, payload, window);
        flow.advertised_window = window;
        await send_ip(flow.guest.mac_address, flow.peer_ip, flow.guest.ip, IpProtocol.TCP, segment);
    }
    function tcp_receive_window(flow) {
        if (!flow.readable)
            return TCP_RECEIVE_WINDOW;
        if (flow.activation)
            return flow.receive_demand ? TCP_RECEIVE_WINDOW : 0;
        return Math.max(0, Math.min(TCP_RECEIVE_WINDOW, Math.floor(flow.readable.desiredSize ?? 0)));
    }
    function update_tcp_window(flow) {
        flow.receive_tail = flow.receive_tail
            .then(async () => {
            if (!flow.closed && flow.established && tcp_receive_window(flow) > flow.advertised_window) {
                await send_tcp(flow, TcpFlag.ACK);
            }
        })
            .catch((error) => {
            abort_tcp_flow(flow, error);
        });
    }
    function wait_for_ack(flow, acknowledgement) {
        return new Promise((resolve, reject) => {
            const waiter = {
                acknowledgement,
                resolve,
                reject,
                timeout: setTimeout(() => {
                    const index = flow.ack_waiters.indexOf(waiter);
                    if (index !== -1)
                        flow.ack_waiters.splice(index, 1);
                    reject(new Error("timed out waiting for guest TCP acknowledgement"));
                }, TCP_TIMEOUT_MS),
            };
            flow.ack_waiters.push(waiter);
        });
    }
    function acknowledge_waiters(flow, acknowledgement) {
        for (let index = flow.ack_waiters.length - 1; index >= 0; index--) {
            const waiter = flow.ack_waiters[index];
            if (waiter.acknowledgement !== acknowledgement)
                continue;
            clearTimeout(waiter.timeout);
            flow.ack_waiters.splice(index, 1);
            waiter.resolve();
        }
    }
    function update_peer_window(flow, window) {
        flow.peer_window = window;
        if (window === 0)
            return;
        for (const waiter of flow.window_waiters.splice(0))
            waiter.resolve();
    }
    async function wait_for_peer_window(flow) {
        while (!flow.closed && flow.peer_window === 0) {
            const waiter = Promise.withResolvers();
            flow.window_waiters.push(waiter);
            await waiter.promise;
        }
        if (flow.closed || flow.local_ended)
            throw new Error("TCP connection is closed");
        return flow.peer_window;
    }
    async function send_tcp_data(flow, data) {
        for (let offset = 0; offset < data.byteLength;) {
            if (flow.closed || flow.local_ended)
                throw new Error("TCP connection is closed");
            const peer_window = await wait_for_peer_window(flow);
            const length = Math.min(TCP_MSS, peer_window, data.byteLength - offset);
            const payload = data.slice(offset, offset + length);
            const acknowledgement = sequence_add(flow.send_sequence, payload.byteLength);
            const acked = wait_for_ack(flow, acknowledgement);
            await send_tcp(flow, TcpFlag.ACK | TcpFlag.PSH, payload);
            flow.send_sequence = acknowledgement;
            await acked;
            offset += length;
        }
    }
    async function send_tcp_fin(flow) {
        if (flow.closed || flow.local_ended)
            return;
        await wait_for_peer_window(flow);
        flow.local_ended = true;
        const acknowledgement = sequence_add(flow.send_sequence, 1);
        const acked = wait_for_ack(flow, acknowledgement);
        await send_tcp(flow, TcpFlag.ACK | TcpFlag.FIN);
        flow.send_sequence = acknowledgement;
        await acked;
        if (flow.remote_ended)
            close_tcp_flow(flow);
    }
    function close_tcp_flow(flow, error) {
        if (flow.closed)
            return;
        flow.closed = true;
        tcp_flows.delete(flow.key);
        if (flow.handshake_timeout !== undefined)
            clearTimeout(flow.handshake_timeout);
        for (const waiter of flow.ack_waiters) {
            clearTimeout(waiter.timeout);
            waiter.reject(error ?? new Error("TCP connection closed"));
        }
        flow.ack_waiters.length = 0;
        for (const waiter of flow.window_waiters) {
            waiter.reject(error ?? new Error("TCP connection closed"));
        }
        flow.window_waiters.length = 0;
        flow.remove_external_abort?.();
        flow.activation_waiter?.reject(error ?? new Error("TCP connection closed"));
        flow.activation_waiter = undefined;
        if (error !== undefined) {
            // A graceful close leaves the session's signal alone: its streams have
            // already ended, and aborting would destroy host resources mid-flush.
            flow.abort?.abort(error);
            try {
                flow.readable?.error(error);
            }
            catch {
                // The stream may already have been closed by the peer.
            }
            flow.writable?.error(error);
            flow.handshake?.reject(error);
        }
        else {
            try {
                flow.readable?.close();
            }
            catch {
                // The peer may already have closed the stream.
            }
        }
    }
    // A reset always reaches close_tcp_flow with an error: closing without one
    // is the graceful path, which leaves the session's signal alone.
    function abort_tcp_flow(flow, error) {
        if (flow.closed)
            return;
        void send_tcp(flow, TcpFlag.RST | TcpFlag.ACK).catch(() => { });
        close_tcp_flow(flow, error ?? new Error("TCP connection reset"));
    }
    // Resets the flows of `guest`, or of every guest, including sessions whose
    // flow closed gracefully but whose callback is still flushing.
    function abort_tcp_flows(error, guest) {
        for (const flow of new Set([...tcp_flows.values(), ...tcp_sessions])) {
            if (guest && flow.guest !== guest)
                continue;
            abort_tcp_flow(flow, error);
            flow.abort?.abort(error);
        }
    }
    function expire_tcp_handshake(flow, message) {
        flow.handshake_timeout = setTimeout(() => {
            abort_tcp_flow(flow, new Error(message));
        }, TCP_TIMEOUT_MS);
    }
    function establish_tcp_flow(flow) {
        flow.established = true;
        flow.activation_waiter?.resolve();
        flow.activation_waiter = undefined;
        if (flow.handshake_timeout !== undefined) {
            clearTimeout(flow.handshake_timeout);
            flow.handshake_timeout = undefined;
        }
    }
    function host_tcp_connection(flow, activate) {
        const readable = new ReadableStream({
            start(controller) {
                flow.readable = controller;
            },
            async pull() {
                flow.receive_demand = true;
                await activate?.();
                update_tcp_window(flow);
            },
            cancel(reason) {
                abort_tcp_flow(flow, reason);
            },
        }, {
            highWaterMark: activate ? 0 : TCP_RECEIVE_WINDOW,
            size(chunk) {
                return chunk.byteLength;
            },
        });
        const writable = new WritableStream({
            start(controller) {
                flow.writable = controller;
            },
            async write(chunk) {
                await activate?.();
                return send_tcp_data(flow, chunk);
            },
            async close() {
                await activate?.();
                return send_tcp_fin(flow);
            },
            abort(reason) {
                abort_tcp_flow(flow, reason);
            },
        });
        return {
            readable,
            writable,
            localAddr: { transport: "tcp", hostname: GATEWAY_ADDRESS, port: flow.peer_port },
            remoteAddr: { transport: "tcp", hostname: flow.guest.address, port: flow.guest_port },
            close() {
                abort_tcp_flow(flow);
            },
        };
    }
    function reject_outbound_tcp(flow, error) {
        const rst = tcp_segment(flow.peer_ip, flow.guest.ip, flow.peer_port, flow.guest_port, 0, flow.receive_sequence, TcpFlag.RST | TcpFlag.ACK);
        void send_ip(flow.guest.mac_address, flow.peer_ip, flow.guest.ip, IpProtocol.TCP, rst);
        close_tcp_flow(flow, error ?? new Error("TCP connection rejected"));
    }
    function start_outbound_tcp(guest, ip, segment) {
        const key = tcp_key(ip.source, segment.source_port, ip.destination, segment.destination_port);
        if (tcp_flows.has(key))
            return;
        const initial = random_sequence();
        const flow = {
            key,
            guest,
            guest_port: segment.source_port,
            peer_ip: ip.destination,
            peer_port: segment.destination_port,
            send_sequence: initial,
            receive_sequence: sequence_add(segment.sequence, 1),
            established: false,
            local_ended: false,
            remote_ended: false,
            closed: false,
            ack_waiters: [],
            window_waiters: [],
            receive_tail: Promise.resolve(),
            advertised_window: TCP_RECEIVE_WINDOW,
            peer_window: segment.window,
        };
        tcp_flows.set(key, flow);
        tcp_sessions.add(flow);
        const abort = new AbortController();
        flow.abort = abort;
        expire_tcp_handshake(flow, `timed out connecting from ${guest.address}:${segment.source_port} to ${ipv4_string(ip.destination)}:${segment.destination_port}`);
        const activate = () => {
            if (flow.activation)
                return flow.activation;
            flow.activation = (async () => {
                const waiter = Promise.withResolvers();
                // Teardown can win while SYN-ACK is still being emitted. Mark the
                // waiter observed before that race; this task still awaits and reports
                // its rejection below when emission succeeds.
                void waiter.promise.catch(() => { });
                flow.activation_waiter = waiter;
                await send_tcp(flow, TcpFlag.SYN | TcpFlag.ACK);
                flow.send_sequence = sequence_add(flow.send_sequence, 1);
                await waiter.promise;
            })();
            return flow.activation;
        };
        const streams = host_tcp_connection(flow, activate);
        const session = {
            target: {
                hostname: ip.destination === GATEWAY_IP ? "127.0.0.1" : ipv4_string(ip.destination),
                port: segment.destination_port,
            },
            readable: streams.readable,
            writable: streams.writable,
            signal: abort.signal,
        };
        Promise.resolve()
            .then(() => connectTcp(session))
            .finally(() => tcp_sessions.delete(flow))
            .then(() => {
            if (flow.closed)
                return;
            if (!flow.activation) {
                reject_outbound_tcp(flow, new Error("TCP handler completed without using the session"));
                return;
            }
            void send_tcp_fin(flow).catch((error) => abort_tcp_flow(flow, error));
        }, (error) => {
            if (flow.closed)
                return;
            if (flow.activation)
                abort_tcp_flow(flow, error);
            else
                reject_outbound_tcp(flow, error);
        });
    }
    async function process_tcp(flow, segment) {
        if (flow.closed)
            return;
        if (segment.flags & TcpFlag.RST) {
            close_tcp_flow(flow, new Error("guest reset TCP connection"));
            return;
        }
        if (segment.flags & TcpFlag.ACK) {
            update_peer_window(flow, segment.window);
            acknowledge_waiters(flow, segment.acknowledgement);
        }
        if (!flow.established) {
            if (flow.handshake) {
                if ((segment.flags & (TcpFlag.SYN | TcpFlag.ACK)) !== (TcpFlag.SYN | TcpFlag.ACK) ||
                    segment.acknowledgement !== flow.send_sequence)
                    return;
                flow.receive_sequence = sequence_add(segment.sequence, 1);
                establish_tcp_flow(flow);
                await send_tcp(flow, TcpFlag.ACK);
                flow.handshake.resolve(host_tcp_connection(flow));
                flow.handshake = undefined;
                return;
            }
            if (segment.flags & TcpFlag.ACK && segment.acknowledgement === flow.send_sequence) {
                establish_tcp_flow(flow);
            }
            return;
        }
        const consumes = segment.payload.byteLength + (segment.flags & TcpFlag.FIN ? 1 : 0);
        if (consumes === 0)
            return;
        if (segment.sequence !== flow.receive_sequence) {
            await send_tcp(flow, TcpFlag.ACK);
            return;
        }
        if (segment.payload.byteLength > 0 && segment.payload.byteLength > tcp_receive_window(flow)) {
            await send_tcp(flow, TcpFlag.ACK);
            return;
        }
        if (segment.payload.byteLength > 0) {
            flow.readable?.enqueue(segment.payload.slice());
            flow.receive_demand = false;
            flow.receive_sequence = sequence_add(flow.receive_sequence, segment.payload.byteLength);
        }
        if (segment.flags & TcpFlag.FIN) {
            flow.receive_sequence = sequence_add(flow.receive_sequence, 1);
            flow.remote_ended = true;
            flow.readable?.close();
        }
        await send_tcp(flow, TcpFlag.ACK);
        if (flow.local_ended && flow.remote_ended && flow.ack_waiters.length === 0) {
            close_tcp_flow(flow);
        }
    }
    function receive_tcp(ip, source_mac) {
        const segment = parse_tcp(ip.payload);
        if (!segment)
            return;
        const guest = attachments.get(ip.source);
        if (!guest)
            return;
        // The latest frame is authoritative if a guest's NIC address changed.
        if (source_mac.some((byte, index) => byte !== guest.mac_address[index]))
            return;
        const key = tcp_key(ip.source, segment.source_port, ip.destination, segment.destination_port);
        const flow = tcp_flows.get(key);
        if (!flow) {
            if (segment.flags & TcpFlag.SYN && !(segment.flags & TcpFlag.ACK)) {
                start_outbound_tcp(guest, ip, segment);
            }
            return;
        }
        flow.receive_tail = flow.receive_tail
            .then(() => process_tcp(flow, segment))
            .catch((error) => {
            abort_tcp_flow(flow, error);
        });
    }
    async function receive_dns(guest, datagram) {
        try {
            const { hostname } = decode_dns_name(datagram.payload, 12);
            const response = dns_response(datagram.payload, await resolveDns(hostname));
            const udp = udp_datagram(53, datagram.source_port, response);
            await send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.UDP, udp);
        }
        catch {
            // A malformed or failed DNS query behaves like an unreachable resolver.
        }
    }
    function receive_udp(ip) {
        const datagram = parse_udp(ip.payload);
        if (!datagram)
            return;
        const guest = attachments.get(ip.source);
        if (!guest)
            return;
        if (ip.destination === GATEWAY_IP && datagram.destination_port === 53) {
            void receive_dns(guest, datagram);
            return;
        }
        if (ip.destination !== GATEWAY_IP)
            return;
        const flow = udp_flows.get(udp_key(ip.source, datagram.source_port, datagram.destination_port));
        if (flow && (flow.controller.desiredSize ?? 0) > 0) {
            flow.controller.enqueue(datagram.payload.slice());
        }
    }
    function receive_arp(frame) {
        if (frame.byteLength < EthernetHeader.size + ArpPacket.size)
            return;
        const ethernet_header = new EthernetHeader(frame);
        const request = new ArpPacket(frame.subarray(EthernetHeader.size));
        if (ethernet_header.type !== EthernetType.ARP ||
            request.hardware_type !== 1 ||
            request.protocol_type !== EthernetType.IPv4 ||
            request.hardware_length !== Mac.size ||
            request.protocol_length !== 4 ||
            request.operation !== 1 ||
            request.target_ip !== GATEWAY_IP)
            return;
        const reply = new Bytes(EthernetHeader.size + ArpPacket.size);
        reply.alloc(EthernetHeader).value = {
            destination: request.sender_mac,
            source: [...GATEWAY_MAC],
            type: EthernetType.ARP,
        };
        reply.alloc(ArpPacket).value = {
            hardware_type: 1,
            protocol_type: EthernetType.IPv4,
            hardware_length: Mac.size,
            protocol_length: 4,
            operation: 2,
            sender_mac: [...GATEWAY_MAC],
            sender_ip: GATEWAY_IP,
            target_mac: request.sender_mac,
            target_ip: request.sender_ip,
        };
        void gateway.send(reply.array);
    }
    function ip_reassembly_key(fragment) {
        return `${fragment.source}:${fragment.destination}:${fragment.protocol}:${fragment.identification}`;
    }
    function discard_ip_reassembly(key) {
        const reassembly = ip_reassemblies.get(key);
        if (!reassembly)
            return;
        clearTimeout(reassembly.timeout);
        ip_reassemblies.delete(key);
    }
    function reassemble_ip(fragment) {
        const key = ip_reassembly_key(fragment);
        if (fragment.offset === 0 && !fragment.more_fragments) {
            discard_ip_reassembly(key);
            return fragment;
        }
        let reassembly = ip_reassemblies.get(key);
        if (!reassembly) {
            if (ip_reassemblies.size === MAX_IP_REASSEMBLIES) {
                discard_ip_reassembly(ip_reassemblies.keys().next().value);
            }
            reassembly = {
                source: fragment.source,
                destination: fragment.destination,
                protocol: fragment.protocol,
                fragments: [],
                timeout: setTimeout(() => discard_ip_reassembly(key), IP_REASSEMBLY_TIMEOUT_MS),
            };
            ip_reassemblies.set(key, reassembly);
        }
        const end = fragment.offset + fragment.payload.byteLength;
        if ((fragment.offset === 0 && end + fragment.header_length > 0xffff) ||
            (reassembly.total_length !== undefined && end > reassembly.total_length)) {
            discard_ip_reassembly(key);
            return;
        }
        const insertion = reassembly.fragments.findIndex((candidate) => fragment.offset < candidate.offset + candidate.payload.byteLength);
        const next = insertion === -1 ? undefined : reassembly.fragments[insertion];
        const previous = insertion === -1
            ? reassembly.fragments.at(-1)
            : insertion === 0
                ? undefined
                : reassembly.fragments[insertion - 1];
        if ((previous && fragment.offset < previous.offset + previous.payload.byteLength) ||
            (next && end > next.offset)) {
            const duplicate = reassembly.fragments.find((candidate) => candidate.offset === fragment.offset &&
                candidate.payload.byteLength === fragment.payload.byteLength);
            if (duplicate && duplicate.payload.every((byte, index) => byte === fragment.payload[index])) {
                return;
            }
            discard_ip_reassembly(key);
            return;
        }
        if (reassembly.fragments.length === MAX_IP_FRAGMENTS) {
            discard_ip_reassembly(key);
            return;
        }
        reassembly.fragments.splice(insertion === -1 ? reassembly.fragments.length : insertion, 0, {
            offset: fragment.offset,
            payload: fragment.payload.slice(),
        });
        if (!fragment.more_fragments) {
            if (reassembly.total_length !== undefined && reassembly.total_length !== end) {
                discard_ip_reassembly(key);
                return;
            }
            if (reassembly.fragments.some((candidate) => candidate.offset >= end)) {
                discard_ip_reassembly(key);
                return;
            }
            reassembly.total_length = end;
        }
        if (reassembly.total_length === undefined || reassembly.fragments[0]?.offset !== 0)
            return;
        let length = 0;
        for (const candidate of reassembly.fragments) {
            if (candidate.offset !== length)
                return;
            length += candidate.payload.byteLength;
        }
        if (length !== reassembly.total_length)
            return;
        const payload = new Uint8Array(length);
        for (const candidate of reassembly.fragments)
            payload.set(candidate.payload, candidate.offset);
        discard_ip_reassembly(key);
        return {
            source: reassembly.source,
            destination: reassembly.destination,
            protocol: reassembly.protocol,
            payload,
        };
    }
    function receive_frame(frame) {
        receive_arp(frame);
        const fragment = parse_ip(frame);
        if (!fragment)
            return;
        const ip = reassemble_ip(fragment);
        if (!ip)
            return;
        const source_mac = new EthernetHeader(frame).source;
        if (ip.protocol === IpProtocol.TCP)
            receive_tcp(ip, source_mac);
        else if (ip.protocol === IpProtocol.UDP)
            receive_udp(ip);
    }
    const gateway = ethernet.addPort(receive_frame);
    function connect_tcp(options) {
        if (options.signal?.aborted)
            return Promise.reject(options.signal.reason);
        if (closed)
            return Promise.reject(new Error("network is closed"));
        if (!valid_port(options.port))
            return Promise.reject(new TypeError("invalid TCP port"));
        let address;
        try {
            address = ipv4_number(options.hostname);
        }
        catch (error) {
            return Promise.reject(error);
        }
        const guest = attachments.get(address);
        if (!guest)
            return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
        const port = allocate_port((candidate) => tcp_flows.has(tcp_key(guest.ip, options.port, GATEWAY_IP, candidate)));
        const initial = random_sequence();
        const handshake = Promise.withResolvers();
        const key = tcp_key(guest.ip, options.port, GATEWAY_IP, port);
        const flow = {
            key,
            guest,
            guest_port: options.port,
            peer_ip: GATEWAY_IP,
            peer_port: port,
            send_sequence: sequence_add(initial, 1),
            receive_sequence: 0,
            established: false,
            local_ended: false,
            remote_ended: false,
            closed: false,
            ack_waiters: [],
            window_waiters: [],
            receive_tail: Promise.resolve(),
            advertised_window: TCP_RECEIVE_WINDOW,
            peer_window: 0,
            handshake,
        };
        tcp_flows.set(key, flow);
        expire_tcp_handshake(flow, `timed out connecting to ${options.hostname}:${options.port}`);
        const syn = tcp_segment(GATEWAY_IP, guest.ip, port, options.port, initial, 0, TcpFlag.SYN);
        void send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.TCP, syn).catch((error) => {
            close_tcp_flow(flow, error);
        });
        if (options.signal) {
            const abort = () => abort_tcp_flow(flow, options.signal.reason);
            options.signal.addEventListener("abort", abort, { once: true });
            flow.remove_external_abort = () => options.signal.removeEventListener("abort", abort);
            if (options.signal.aborted)
                abort();
        }
        return handshake.promise;
    }
    function connect_udp(options) {
        if (closed)
            return Promise.reject(new Error("network is closed"));
        if (!valid_port(options.port))
            return Promise.reject(new TypeError("invalid UDP port"));
        let address;
        try {
            address = ipv4_number(options.hostname);
        }
        catch (error) {
            return Promise.reject(error);
        }
        const guest = attachments.get(address);
        if (!guest)
            return Promise.reject(new Error(`${options.hostname} is not attached to this network`));
        const host_port = allocate_port((candidate) => udp_flows.has(udp_key(guest.ip, options.port, candidate)));
        const key = udp_key(guest.ip, options.port, host_port);
        let controller;
        const readable = new ReadableStream({
            start(value) {
                controller = value;
            },
            cancel() {
                close();
            },
        }, {
            highWaterMark: UDP_READABLE_QUEUE_CAP,
            size() {
                return 1;
            },
        });
        const flow = {
            key,
            guest,
            guest_port: options.port,
            host_port,
            readable,
            controller,
            closed: false,
        };
        udp_flows.set(key, flow);
        const close = () => {
            if (flow.closed)
                return;
            flow.closed = true;
            udp_flows.delete(key);
            try {
                controller.close();
            }
            catch {
                // The stream was already cancelled.
            }
        };
        const writable = new WritableStream({
            async write(payload) {
                if (flow.closed)
                    throw new Error("UDP connection is closed");
                const datagram = udp_datagram(host_port, options.port, payload);
                await send_ip(guest.mac_address, GATEWAY_IP, guest.ip, IpProtocol.UDP, datagram);
            },
            close,
            abort: close,
        });
        return Promise.resolve({
            readable,
            writable,
            localAddr: { transport: "udp", hostname: GATEWAY_ADDRESS, port: host_port },
            remoteAddr: { transport: "udp", hostname: guest.address, port: options.port },
            close,
        });
    }
    const network = {
        gateway: GATEWAY_ADDRESS,
        attach(agent) {
            return attach_guest(network, agent);
        },
        connect(options) {
            return options.transport === "udp" ? connect_udp(options) : connect_tcp(options);
        },
        [do_attach_guest]() {
            if (closed)
                throw new Error("network is closed");
            if (next_address > 254)
                throw new Error("network has no guest addresses left");
            const suffix = next_address++;
            const address = `192.0.2.${suffix}`;
            const ip = ipv4_number(address);
            const mac_address = [0x02, 0, 0, 0, 0, suffix];
            const device = ethernetDevice(ethernet, { macAddress: mac_address });
            let attached = true;
            const attachment = {
                address,
                ip,
                mac_address,
                device,
                close() {
                    if (!attached)
                        return;
                    attached = false;
                    attachments.delete(ip);
                    abort_tcp_flows(new Error("guest detached from network"), attachment);
                    for (const flow of udp_flows.values()) {
                        if (flow.guest === attachment) {
                            flow.closed = true;
                            udp_flows.delete(flow.key);
                            flow.controller.close();
                        }
                    }
                    for (const [key, reassembly] of ip_reassemblies) {
                        if (reassembly.source === ip)
                            discard_ip_reassembly(key);
                    }
                },
            };
            attachments.set(ip, attachment);
            return attachment;
        },
        close() {
            if (closed)
                return;
            closed = true;
            abort_tcp_flows(new Error("network closed"));
            for (const flow of udp_flows.values()) {
                flow.closed = true;
                flow.controller.close();
            }
            tcp_flows.clear();
            udp_flows.clear();
            for (const key of ip_reassemblies.keys())
                discard_ip_reassembly(key);
            attachments.clear();
            gateway.close();
            ethernet.close();
        },
        [Symbol.dispose]() {
            network.close();
        },
    };
    return network;
}
function attach_guest(network, agent) {
    if (networked_agents.has(agent))
        throw new Error("guest agent already has a network attachment");
    const attachment = network[do_attach_guest]();
    networked_agents.add(agent);
    let configured = false;
    const plugin = {
        configure(setup) {
            if (configured)
                throw new Error("guest network is already attached to a machine");
            configured = true;
            setup.devices.add(attachment.device);
        },
        async booted(machine) {
            await wait_for_agent(agent, machine);
            await configure_guest_network(agent, attachment.address, network.gateway);
        },
    };
    void attachment.device.closed.finally(() => attachment.close()).catch(() => { });
    function connect(options) {
        if (options.transport === "udp") {
            return network.connect({ ...options, hostname: attachment.address });
        }
        return network.connect({ ...options, hostname: attachment.address });
    }
    const guest_network = {
        address: attachment.address,
        connect,
        [machinePlugin]() {
            return plugin;
        },
    };
    return guest_network;
}
