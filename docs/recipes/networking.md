# Networking

A machine has no network until you attach a card to one. Cards on the same
switch can reach each other.

[Recipes](README.md) · [`lowland/network`](../reference/network.md) · [`lowland/node`](../reference/node.md)

## Reach the internet from Node.js

```js
import { networkDevice } from "lowland/devices";
import { natNetwork } from "lowland/node";

using network = natNetwork();
const nic = networkDevice(network, { dhcp: true });
// Boot with `nic` in devices.
```

The guest gets an address, DNS, TCP and UDP through your process. In the guest,
`127.0.0.1` is the guest itself. To reach a server on your host, use one of the
host's other addresses and make sure the server listens on it.

## Reach the web from a browser

A page cannot open TCP connections, so this turns the guest's HTTP requests
into `fetch()` calls.

```js
import { networkDevice } from "lowland/devices";
import { dhcpServer, dnsServer, ethernetNetwork, httpToFetch, ipv4Host } from "lowland/network";

using lan = ethernetNetwork();
using router = ipv4Host(lan, "192.0.2.1/24");
using dhcp = dhcpServer(router, { dns: [router.address] });
using dns = dnsServer(router, () => [{ type: "A", data: router.address }]);
using http = router.listenTcp(80, httpToFetch((request) => fetch(request)));

const nic = networkDevice(lan, { dhcp: true });
// Boot with `nic` in devices.
```

Use `http://` URLs in the guest. The page requests them over HTTPS, and the
browser's cross-origin rules apply.

## Fetch from a server in the guest

This continues from a `router`, `dhcp` and `nic` like the ones above, after a
server in the guest starts listening on port 8080.

```js
import { fetchToHttp } from "lowland/network";

const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
const handle = fetchToHttp(({ signal }) => router.connect(address, { port: 8080, signal }));
const response = await handle(new Request("http://app.test/status"));
console.log(await response.text());
```

For other protocols, `router.connect(address, { port })` returns a TCP stream
with `readable` and `writable`. Add `transport: "udp"` for datagrams.

## Restrict outgoing connections

Build the router yourself and check each connection. `allowed` is a set of
numeric addresses. This leaves UDP off.

```js
import { resolve } from "node:dns/promises";
import { dhcpServer, dnsServer, ethernetNetwork, ipv4Host } from "lowland/network";
import { nodeTcpProxy } from "lowland/node";

async function hostDns(name, type) {
  try {
    return (await resolve(name, type)).map((data) => ({ type, data }));
  } catch (error) {
    if (error.code === "ENOTFOUND") return undefined;
    if (error.code === "ENODATA") return [];
    throw error;
  }
}

using lan = ethernetNetwork();
using router = ipv4Host(lan, "192.0.2.1/24");
using dhcp = dhcpServer(router, { gateway: router.address, dns: [router.address] });
using dns = dnsServer(router, hostDns);

const proxy = nodeTcpProxy();
using tcp = router.forwardTcp((session) => {
  if (!allowed.has(session.target.hostname) || session.target.port !== 443) {
    throw new Error("blocked");
  }
  return proxy(session);
});
```

To give a name to a guest, answer for it first:

```js
using dns = dnsServer(router, (name, type) =>
  name === "app.test" ? [{ type: "A", data: address }] : hostDns(name, type));
```

## Connect two machines

```js
import { networkDevice } from "lowland/devices";
import { dhcpServer, ethernetNetwork, ipv4Host } from "lowland/network";

using lan = ethernetNetwork();
using router = ipv4Host(lan, "192.0.2.1/24");
using dhcp = dhcpServer(router);

const first = networkDevice(lan, { dhcp: true });
const second = networkDevice(lan, { dhcp: true });
// Boot one machine with `first` and another with `second`.
```

Guests on one switch reach each other directly, past any check on the router.
Use separate switches to keep them apart.

## Connect machines in different tabs

Give each tab its own switch and link the switches. Give each guest a static
address with a boot argument, such as
`args: ["ip=192.0.2.20:::255.255.255.0:peer:eth0:off"]`.

```js
const link = new BroadcastChannel(name);
const port = lan.addPort((frame) => link.postMessage(frame));
link.onmessage = ({ data }) => void port.send(data);
```

Any page that knows the channel name can read and send frames. Between
computers, use an open WebRTC data channel as `link`:

```js
link.binaryType = "arraybuffer";
const port = lan.addPort((frame) => {
  if (link.readyState === "open" && link.bufferedAmount < 1024 * 1024) link.send(frame);
});
link.onmessage = ({ data }) => {
  if (data instanceof ArrayBuffer && data.byteLength >= 14 && data.byteLength <= 1514) {
    void port.send(new Uint8Array(data));
  }
};
```

## Use several network cards

`dhcp: true` configures the one card that answers. With several, leave it out
and choose one with `args: ["ip=:::::eth1:dhcp"]`.
