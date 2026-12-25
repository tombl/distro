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

This continues from a `router`, `dhcp`, `nic` and `guest` like the ones above.
A connection fails until the server listens, so this tries again.

```js
import { fetchToHttp } from "lowland/network";

await guest.fs.writeTextFile("/tmp/index.html", "Hello\n");
await using server = await guest.spawn(["httpd", "-f", "-p", "8080", "-h", "/tmp"]);

const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
const handle = fetchToHttp(async ({ signal }) => {
  for (let tries = 1; ; tries++) {
    try {
      return await router.connect(address, { port: 8080, signal });
    } catch (error) {
      if (tries === 50) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});
const response = await handle(new Request("http://app.test/"));
console.log(await response.text());
```

For other protocols, `router.connect(address, { port })` returns a TCP stream
with `readable` and `writable`. Add `transport: "udp"` for datagrams.

## Allow only one host

Answer DNS for that name alone, and check the host of each request:

```js
import { networkDevice } from "lowland/devices";
import { dhcpServer, dnsServer, ethernetNetwork, httpToFetch, ipv4Host } from "lowland/network";

const allowed = "example.com";

using lan = ethernetNetwork();
using router = ipv4Host(lan, "192.0.2.1/24");
using dhcp = dhcpServer(router, { dns: [router.address] });
using dns = dnsServer(router, (name) =>
  name === allowed ? [{ type: "A", data: router.address }] : undefined);
using http = router.listenTcp(80, httpToFetch((request) =>
  new URL(request.url).hostname === allowed
    ? fetch(request)
    : new Response("blocked\n", { status: 403 })));

const nic = networkDevice(lan, { dhcp: true });
// Boot with `nic` in devices.
```

The guest uses `http://` URLs, as above, and has no other way out. This works in
Node.js too.

For other protocols, `router.forwardTcp()` can check the address in
`session.target` before it calls `nodeTcpProxy()`. That does not restrict a
guest to one site: many sites can share an address.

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

## Use IPv6

`natNetwork()` already gives guests IPv6. On a network you build yourself, add
a router for it. It needs no DHCP: guests take an address in its `/64`.

```js
import { networkDevice } from "lowland/devices";
import { ethernetNetwork, ipv6Host } from "lowland/network";

using lan = ethernetNetwork();
using router6 = ipv6Host(lan, "fd00::1/64", { router: true });

const nic = networkDevice(lan);
const address = router6.addressOf(nic);
// Boot with `nic` in devices, and run `ip link set eth0 up` in the guest.
```

`router6` listens, connects and forwards like an `ipv4Host()`, and one network
can have both. A guest checks for a second or two that nobody else has its
address before it uses it.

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
