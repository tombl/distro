// SPDX-License-Identifier: MIT

/// <reference lib="esnext.disposable" preserve="true" />

import { BROADCAST_MAC, ipv4Number, ipv4String } from "./inet.ts";
import { mac_key } from "./ethernet.ts";
import type { MacAddress } from "../internal/ethernet.ts";
import type { IPv4Host, UdpDatagram } from "./types.ts";
import { dispose } from "../internal/disposal.ts";

const SERVER_PORT = 67;
const CLIENT_PORT = 68;
const MAGIC_COOKIE = 0x63825363;
/** op, htype, hlen, hops, xid, secs, flags, four addresses, chaddr, sname, file. */
const BOOTP_SIZE = 236;
const OPTIONS_OFFSET = BOOTP_SIZE + 4;

const MessageType = {
  DISCOVER: 1,
  OFFER: 2,
  REQUEST: 3,
  DECLINE: 4,
  ACK: 5,
  NAK: 6,
  RELEASE: 7,
} as const;

const Option = {
  PAD: 0,
  SUBNET_MASK: 1,
  ROUTER: 3,
  DNS: 6,
  HOSTNAME: 12,
  BROADCAST: 28,
  REQUESTED_ADDRESS: 50,
  LEASE_TIME: 51,
  MESSAGE_TYPE: 53,
  SERVER_ID: 54,
  END: 255,
} as const;

export interface DhcpServerOptions {
  /** Offered as the router. No router is offered by default. */
  readonly gateway?: string;
  /** Offered as name servers. None are offered by default. */
  readonly dns?: readonly string[];
  /**
   * First and last address to lease, inclusive. Defaults to every address in
   * the host's subnet. The network, broadcast, host, gateway and name server
   * addresses are never leased.
   */
  readonly pool?: readonly [string, string];
  /** Offered as the client's hostname. Defaults to `lowland`. */
  readonly hostname?: string;
}

/** A DHCP service on a host's UDP port 67, created by `dhcpServer`. */
export interface DhcpServer extends Disposable {
  /**
   * Resolves with the address acknowledged for `macAddress`, waiting for the
   * client to finish if it has not yet.
   */
  addressOf(
    client: { readonly macAddress: MacAddress },
    options?: { readonly signal?: AbortSignal },
  ): Promise<string>;
  /** The address acknowledged for `macAddress`, if any. */
  lookup(client: { readonly macAddress: MacAddress }): string | undefined;
  /** Stops answering and rejects pending `addressOf` calls. */
  close(): void;
}

interface Lease {
  readonly address: number;
  readonly signal: AbortSignal;
  readonly release: () => void;
  acknowledged: boolean;
}

interface Waiter {
  resolve(address: string): void;
  reject(reason: unknown): void;
}

interface Message {
  readonly xid: number;
  readonly flags: number;
  readonly ciaddr: number;
  readonly chaddr: Uint8Array;
  readonly type: number;
  readonly options: ReadonlyMap<number, Uint8Array>;
}

/** Parses a BOOTREQUEST carrying a DHCP message type, or returns undefined. */
function parse_message(data: Uint8Array): Message | undefined {
  if (data.byteLength < OPTIONS_OFFSET + 1) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // A request from an Ethernet client: op BOOTREQUEST, htype 1, hlen 6.
  if (data[0] !== 1 || data[1] !== 1 || data[2] !== 6) return;
  if (view.getUint32(BOOTP_SIZE) !== MAGIC_COOKIE) return;

  const options = new Map<number, Uint8Array>();
  let offset = OPTIONS_OFFSET;
  for (;;) {
    if (offset >= data.byteLength) return;
    const code = data[offset++]!;
    if (code === Option.END) break;
    if (code === Option.PAD) continue;
    if (offset >= data.byteLength) return;
    const length = data[offset++]!;
    if (offset + length > data.byteLength) return;
    // RFC 3396 splits long options; join repeats.
    const value = data.subarray(offset, offset + length);
    const previous = options.get(code);
    options.set(code, previous ? new Uint8Array([...previous, ...value]) : value);
    offset += length;
  }

  const type = options.get(Option.MESSAGE_TYPE);
  if (type?.byteLength !== 1) return;
  return {
    xid: view.getUint32(4),
    flags: view.getUint16(10),
    ciaddr: view.getUint32(12),
    chaddr: data.subarray(28, 34),
    type: type[0]!,
    options,
  };
}

function option_address(options: ReadonlyMap<number, Uint8Array>, code: number) {
  const value = options.get(code);
  if (value?.byteLength !== 4) return;
  return new DataView(value.buffer, value.byteOffset, 4).getUint32(0);
}

/**
 * Runs a DHCP server on `host`. Each Ethernet client gets the lowest free
 * address in the pool, keeps it for as long as its Ethernet port is open,
 * and gets the same one back when it asks again. Leases never expire on a
 * timer: the address returns to the pool when the client's port closes.
 */
export function dhcpServer(
  host: Pick<IPv4Host, "bindUdp" | "address" | "prefixLength">,
  options: DhcpServerOptions = {},
): DhcpServer {
  const { prefixLength } = host;
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > 30) {
    throw new RangeError(`a /${prefixLength} subnet has no addresses to lease`);
  }
  const server_address = ipv4Number(host.address);
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  const network = (server_address & mask) >>> 0;
  const broadcast = (network | ~mask) >>> 0;
  const gateway = options.gateway === undefined ? undefined : ipv4Number(options.gateway);
  const dns = (options.dns ?? []).map(ipv4Number);
  if (dns.length > 63) throw new RangeError("DHCP offers at most 63 name servers");
  const hostname = new TextEncoder().encode(options.hostname ?? "lowland");
  if (hostname.byteLength === 0 || hostname.byteLength > 255) {
    throw new RangeError("the DHCP hostname must be 1 to 255 bytes");
  }

  let first = network + 1;
  let last = broadcast - 1;
  if (options.pool) {
    first = ipv4Number(options.pool[0]);
    last = ipv4Number(options.pool[1]);
    if ((first & mask) >>> 0 !== network || (last & mask) >>> 0 !== network || first > last) {
      throw new RangeError(
        `DHCP pool ${options.pool[0]}-${options.pool[1]} is not a range in ${ipv4String(network)}/${prefixLength}`,
      );
    }
  }
  const reserved = new Set([
    network,
    broadcast,
    server_address,
    ...(gateway === undefined ? [] : [gateway]),
    ...dns,
  ]);

  const leases = new Map<number, Lease>();
  const in_use = new Set<number>();
  const waiters = new Map<number, Set<Waiter>>();
  let closed = false;

  function allocate(preferred?: number) {
    const free = (address: number) =>
      address >= first && address <= last && !reserved.has(address) && !in_use.has(address);
    if (preferred !== undefined && free(preferred)) return preferred;
    for (let address = first; address <= last; address++) {
      if (free(address)) return address;
    }
  }

  function drop(key: number) {
    const lease = leases.get(key);
    if (!lease) return;
    leases.delete(key);
    in_use.delete(lease.address);
    lease.release();
  }

  function lease_for(key: number, signal: AbortSignal, preferred?: number) {
    const existing = leases.get(key);
    // The same client on a new Ethernet port keeps its address, but now lives
    // as long as the new port.
    if (existing && existing.signal === signal) return existing;
    const address = existing?.address ?? allocate(preferred);
    if (address === undefined) return;
    if (existing) drop(key);
    const on_abort = () => {
      if (leases.get(key) === lease) drop(key);
    };
    signal.addEventListener("abort", on_abort, { once: true });
    const lease: Lease = {
      address,
      signal,
      release: () => signal.removeEventListener("abort", on_abort),
      acknowledged: existing?.acknowledged ?? false,
    };
    leases.set(key, lease);
    in_use.add(address);
    return lease;
  }

  function reply(packet: UdpDatagram, request: Message, type: number, address: number) {
    const options: [number, Uint8Array][] = [
      [Option.MESSAGE_TYPE, Uint8Array.of(type)],
      [Option.SERVER_ID, address_bytes(server_address)],
    ];
    if (type !== MessageType.NAK) {
      options.push(
        // Leases last as long as the client's port, so never renew.
        [Option.LEASE_TIME, address_bytes(0xffffffff)],
        [Option.SUBNET_MASK, address_bytes(mask)],
        [Option.BROADCAST, address_bytes(broadcast)],
        [Option.HOSTNAME, hostname],
      );
      if (gateway !== undefined) options.push([Option.ROUTER, address_bytes(gateway)]);
      if (dns.length) options.push([Option.DNS, addresses_bytes(dns)]);
    }

    const size =
      OPTIONS_OFFSET + options.reduce((total, [, value]) => total + 2 + value.byteLength, 0) + 1;
    const data = new Uint8Array(Math.max(size, 300));
    const view = new DataView(data.buffer);
    data.set([2, 1, 6, 0]);
    view.setUint32(4, request.xid);
    view.setUint16(10, request.flags & 0x8000);
    view.setUint32(16, address);
    view.setUint32(20, server_address);
    data.set(request.chaddr, 28);
    view.setUint32(BOOTP_SIZE, MAGIC_COOKIE);
    let offset = OPTIONS_OFFSET;
    for (const [code, value] of options) {
      data[offset++] = code;
      data[offset++] = value.byteLength;
      data.set(value, offset);
      offset += value.byteLength;
    }
    data[offset] = Option.END;

    // The client has no address yet, so answer every client by broadcast.
    packet
      .reply(data, { hostname: "255.255.255.255", port: CLIENT_PORT, macAddress: BROADCAST_MAC })
      .catch(() => {
        // A lost answer is retried by the client.
      });
  }

  function acknowledge(key: number, lease: Lease) {
    lease.acknowledged = true;
    const pending = waiters.get(key);
    if (!pending) return;
    waiters.delete(key);
    for (const waiter of pending) waiter.resolve(ipv4String(lease.address));
  }

  function receive(packet: UdpDatagram) {
    if (closed || packet.signal.aborted || packet.source.port !== CLIENT_PORT) return;
    const message = parse_message(packet.data);
    if (!message) return;
    const key = mac_key(message.chaddr);
    if (mac_key(packet.macAddress) !== key) return;
    const requested = option_address(message.options, Option.REQUESTED_ADDRESS);
    const server_id = option_address(message.options, Option.SERVER_ID);

    switch (message.type) {
      case MessageType.DISCOVER: {
        const lease = lease_for(key, packet.signal, requested);
        // With the pool exhausted, stay silent as RFC 2131 allows.
        if (lease) reply(packet, message, MessageType.OFFER, lease.address);
        return;
      }
      case MessageType.REQUEST: {
        if (server_id !== undefined && server_id !== server_address) {
          // The client chose another server's offer.
          if (!leases.get(key)?.acknowledged) drop(key);
          return;
        }
        // SELECTING and INIT-REBOOT name the address in an option;
        // RENEWING and REBINDING use ciaddr.
        const wanted = requested ?? (message.ciaddr || undefined);
        const existing = leases.get(key);
        if (wanted !== undefined && existing && existing.address !== wanted) {
          reply(packet, message, MessageType.NAK, 0);
          return;
        }
        const lease = lease_for(key, packet.signal, wanted);
        if (!lease || (wanted !== undefined && lease.address !== wanted)) {
          if (lease && !lease.acknowledged) drop(key);
          reply(packet, message, MessageType.NAK, 0);
          return;
        }
        acknowledge(key, lease);
        reply(packet, message, MessageType.ACK, lease.address);
        return;
      }
      case MessageType.DECLINE:
      case MessageType.RELEASE: {
        const lease = leases.get(key);
        const address = message.type === MessageType.RELEASE ? message.ciaddr : requested;
        if (lease && lease.address === address) drop(key);
        return;
      }
    }
  }

  const binding = host.bindUdp(SERVER_PORT, receive);

  function close() {
    if (closed) return;
    closed = true;
    binding.close();
    for (const key of [...leases.keys()]) drop(key);
    const error = new Error("the DHCP server is closed");
    for (const pending of waiters.values()) {
      for (const waiter of pending) waiter.reject(error);
    }
    waiters.clear();
  }

  return {
    addressOf({ macAddress }, { signal } = {}) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const key = mac_key(macAddress);
      const lease = leases.get(key);
      if (lease?.acknowledged) return Promise.resolve(ipv4String(lease.address));
      if (closed) return Promise.reject(new Error("the DHCP server is closed"));
      return new Promise<string>((resolve, reject) => {
        const on_abort = () => {
          remove();
          reject(signal!.reason);
        };
        const remove = () => {
          signal?.removeEventListener("abort", on_abort);
          const pending = waiters.get(key);
          pending?.delete(waiter);
          if (pending?.size === 0) waiters.delete(key);
        };
        const waiter: Waiter = {
          resolve(address) {
            remove();
            resolve(address);
          },
          reject(reason) {
            remove();
            reject(reason);
          },
        };
        signal?.addEventListener("abort", on_abort, { once: true });
        let pending = waiters.get(key);
        if (!pending) waiters.set(key, (pending = new Set()));
        pending.add(waiter);
      });
    },
    lookup({ macAddress }) {
      const lease = leases.get(mac_key(macAddress));
      return lease?.acknowledged ? ipv4String(lease.address) : undefined;
    },
    close,
    [dispose]: close,
  };
}

function address_bytes(address: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, address);
  return bytes;
}

function addresses_bytes(addresses: readonly number[]) {
  const bytes = new Uint8Array(addresses.length * 4);
  addresses.forEach((address, index) => bytes.set(address_bytes(address), index * 4));
  return bytes;
}
