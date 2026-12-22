# Networking

[Library](README.md) · [Manual](../README.md)

A machine with no network card has loopback. To let two machines exchange
frames, create one switch and give each machine a separate card. The switch
learns MAC addresses and floods broadcasts, multicast and unknown destinations.
It has no IP address of its own.

## A switch in your process

```js
import { networkDevice } from "lowland/devices";
import { ethernetNetwork } from "lowland/network";

using lan = ethernetNetwork();
const first = networkDevice(lan);
const second = networkDevice(lan);
```

Pass each card in the corresponding machine’s `devices` array. With this
setup the guests configure their own interfaces. They can use any Ethernet
protocol between themselves. JavaScript can also attach directly using
`lan.addPort()`.

## Give Linux an IP address

To configure Linux before it runs `/init`, add a JavaScript host to the
switch and run DHCP on it. Here `initramfs` is a bootable archive containing
your own init program.

```js
import { networkDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { dhcpServer, ethernetNetwork, ipv4Host } from "lowland/network";

using lan = ethernetNetwork();
using router = ipv4Host(lan, "192.0.2.1/24");
using dhcp = dhcpServer(router);

const nic = networkDevice(lan, { dhcp: true });
await using machine = await bootMachine({ cpus: 1, devices: [nic], initramfs: [initramfs] });
const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
```

`dhcp: true` adds `ip=dhcp`. Linux waits for DHCP on one responding
interface. With several NICs, omit the option and use a kernel argument
such as `ip=:::::eth1:dhcp` to select an interface, or configure them in
userspace. The machine owns its NIC. Closing it releases its lease. The
switch and its services belong to you and can outlive any one machine.

For several guests, repeat the NIC and boot steps. Guests on this LAN can
reach each other directly. This DHCP server advertises no default route or
DNS server unless you specify one. To go further, replace the `dhcp` line
above with one of the following setups **before** booting.

## In Node.js

For the usual setup, `natNetwork()` replaces the switch, router and services
above. The guest gets an address, DNS, and TCP and UDP through the host's
sockets, and `192.0.2.1` reaches the host's loopback.

```js
import { networkDevice } from "lowland/devices";
import { natNetwork } from "lowland/node";

using network = natNetwork();
const nic = networkDevice(network, { dhcp: true });
```

To choose the services yourself, forward each from your own router.

```js
import { resolve } from "node:dns/promises";
import { dnsServer } from "lowland/network";
import { nodeTcpProxy, nodeUdpProxy } from "lowland/node";

// Translate Node's results into DNS records.
async function hostDns(name, type) {
  try {
    return (await resolve(name, type)).map(data => ({ type, data }));
  } catch (error) {
    if (error.code === "ENOTFOUND") return undefined;
    if (error.code === "ENODATA") return [];
    throw error;
  }
}

using dhcp = dhcpServer(router, { gateway: router.address, dns: [router.address] });
using dns = dnsServer(router, hostDns);
using tcp = router.forwardTcp(nodeTcpProxy());
using udp = router.forwardUdp(nodeUdpProxy());
```

The guest can now reach destinations available to the Node process. In the
guest, `127.0.0.1` is the guest itself. To reach a server on the host, use
one of the host’s other addresses and make sure the server listens on it.
Linux writes nameservers to `/proc/net/pnp`. Lowland images link
`/etc/resolv.conf` to that file. The router answers pings to its own address,
but does not forward pings elsewhere.

Your DNS function returns a list of records, an empty list if the name exists
without any, or `undefined` if it does not exist. An error tells the guest to
try again. Records of another type than the guest asked for are left out.

Select the services you need. For example, to restrict outgoing TCP by
destination, replace the TCP handler with one that checks both the numeric
address and the port. Leave UDP forwarding off if you only need DNS.

```js
const proxy = nodeTcpProxy();
using tcp = router.forwardTcp(session => {
  if (session.target.hostname !== allowedAddress || session.target.port !== 443) {
    throw new Error("blocked");
  }
  return proxy(session);
});
```

Guests on one switch can bypass this handler when talking directly to each
other. Give guests separate switches when they should have separate networks.

## In a browser

```js
import { dnsServer, httpToFetch } from "lowland/network";

using dhcp = dhcpServer(router, { dns: [router.address] });
using dns = dnsServer(router, () => [{ type: "A", data: router.address }]);
using http = router.listenTcp(80, httpToFetch(request => fetch(request)));
```

DNS returns the router’s real address for every A query. The guest sends
plain HTTP to port 80. The handler takes the destination from the Host header
and calls your function with an HTTPS Request. Each connection carries one
request. Browser cross-origin rules apply. A guest program using an
`https://` URL tries to speak TLS itself, which this handler cannot translate.

## Connecting into a guest

`addressOf` resolves when DHCP acknowledges a lease. Wait separately for
the guest application to start listening. Open a TCP stream or exchange
UDP datagrams using the same JavaScript host.

```js
const stream = await router.connect(address, { port: 8080 });
const socket = await router.connect(address, { port: 3000, transport: "udp" });
```

Both expose `readable`, `writable` and `close()`. Each UDP chunk represents
one datagram. Closing a TCP writer ends just the sending direction.
To call an HTTP server through a Fetch-style interface, use the reverse
adapter. Each request opens its own connection.

```js
import { fetchToHttp } from "lowland/network";

const handle = fetchToHttp(({ signal }) => router.connect(address, { port: 8080, signal }));
const response = await handle(new Request("http://app.test/status"));
console.log(await response.text());
```

## Connecting guests in separate tabs

Give each tab its own switch. Attach a guest in each tab with a different
static address on the same subnet, using a kernel argument such as
`ip=192.0.2.20:::255.255.255.0:peer:eth0:off`. Connect the switches through
a port in each tab. Choose a fresh channel name and share it only with
trusted peers. Any page that joins the channel can read and inject frames.

```js
const link = new BroadcastChannel(name);
const port = lan.addPort(frame => link.postMessage(frame));
link.onmessage = ({ data }) => void port.send(data);
```

Close the port and channel when you have finished with the link.

For peers on different machines, your app can supply an open WebRTC data
channel. Exchange connection details and choose which peer to trust in your
app. Replace the `BroadcastChannel` and its two handlers with the following,
using a dedicated `RTCDataChannel` named `link`. Drop frames if the channel's
send queue reaches 1 MiB.

```js
link.binaryType = "arraybuffer";
const port = lan.addPort(frame => {
  if (link.readyState === "open" && link.bufferedAmount < 1024 * 1024) {
    link.send(frame);
  }
});
link.onmessage = ({ data }) => {
  if (data instanceof ArrayBuffer && data.byteLength >= 14 && data.byteLength <= 1514) {
    void port.send(new Uint8Array(data));
  }
};
```

[Next · Your own software](your-own-software.md)
