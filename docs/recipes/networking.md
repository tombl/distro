# Give a machine a network

Start with a switch. A machine with no NIC can still use loopback. Two NICs
on the same switch can exchange Ethernet frames, even with no JavaScript IP
stack. Add an IPv4 host when you want JavaScript to participate.

## Try two hosts without Linux

```js
import { ethernetNetwork, ipv4Host } from "lowland/network"

using lan = ethernetNetwork()
using server = ipv4Host(lan, "192.0.2.1/24")
using client = ipv4Host(lan, "192.0.2.2/24")

using tcp = server.listenTcp(7000, session => session.readable.pipeTo(session.writable))
using udp = server.bindUdp(7000, packet => packet.reply(packet.data))
const bytes = new TextEncoder().encode("hello")

const stream = await client.connect(server.address, { port: 7000 })
const writer = stream.writable.getWriter()
await writer.write(bytes)
await writer.close()
console.log(await new Response(stream.readable).text())

const socket = await client.connect(server.address, { port: 7000, transport: "udp" })
await socket.writable.getWriter().write(bytes)
const { value } = await socket.readable.getReader().read()
console.log(new TextDecoder().decode(value))
socket.close()
```

Closing the TCP writer sends FIN and leaves the reader open. Each UDP chunk
is one datagram, including an empty one. A full receive queue drops datagrams.
`connect` takes a numeric address on the same subnet and resolves it with ARP.

## Boot Linux with host networking in Node

Here `initramfs` is a bootable archive containing your own `/init`. Keep the
switch and services alive for as long as machines need them.

```js
import { resolve } from "node:dns/promises"
import { networkDevice } from "lowland/devices"
import { bootMachine } from "lowland/machine"
import { dhcpServer, dnsServer, ethernetNetwork, ipv4Host } from "lowland/network"
import { nodeTcpProxy, nodeUdpProxy } from "lowland/node"

// Translate Node's results into DNS records.
async function hostDns(name, type) {
  try {
    return (await resolve(name, type)).map(data => ({ type, data }))
  } catch (error) {
    if (error.code === "ENOTFOUND") return undefined
    if (error.code === "ENODATA") return []
    throw error
  }
}

using lan = ethernetNetwork()
using router = ipv4Host(lan, "192.0.2.1/24")
using dhcp = dhcpServer(router, { gateway: router.address, dns: [router.address] })
using dns = dnsServer(router, hostDns)
using tcp = router.forwardTcp(nodeTcpProxy())
using udp = router.forwardUdp(nodeUdpProxy())

const nic = networkDevice(lan, { dhcp: true })
await using machine = await bootMachine({ cpus: 1, devices: [nic], initramfs: [initramfs] })
const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) })
console.log(address)
await machine.exited
```

The router is one host with four independent services. The Node proxies give
clients access to destinations the Node process can reach. In the guest,
`127.0.0.1` is the guest itself. To reach a server on the host, use one of the
host's other addresses and make sure the server listens on it.

For a private LAN, use `dhcpServer(router)` alone and omit DNS and both
forwarders. To join more guests, create one NIC per machine on the same LAN.
Give static hosts addresses outside the DHCP pool, for example by setting
`pool: ["192.0.2.100", "192.0.2.199"]`.

The DNS server only knows what your function tells it. Return a list of
records, an empty list if the name exists without any, or `undefined` if it
does not exist. An error tells the guest to try again. Records of another type
than the guest asked for are left out. To name a guest and look up everything
else on the host:

```js
using dns = dnsServer(router, (name, type) =>
  name === "app.test" ? [{ type: "A", data: address }] : hostDns(name, type))
```

`dhcp: true` contributes the machine-wide Linux argument `ip=dhcp`. Linux waits
for a reply before running init and configures one responding interface. For
several NICs, omit that option and select one with
`args: ["ip=:::::eth1:dhcp"]`, or configure interfaces in userspace. Omit the
option for offline boots. Linux writes the DNS settings to `/proc/net/pnp`.

The machine owns its NIC from the call to `bootMachine`. Closing the NIC
releases its lease and ends peer sessions. Create a fresh NIC for the next
boot. A DHCP acknowledgement gives you the IP address. Wait for the
application's own readiness signal before connecting to a service.

## Serve HTTP through Fetch in a browser

With the same `lan` and `router`, replace the four Node services with these
three bindings. DNS sends every A query to the router, so no default route is
needed. Only DNS and HTTP are open.

```js
import { httpToFetch } from "lowland/network"

using dhcp = dhcpServer(router, { dns: [router.address] })
using dns = dnsServer(router, () => [{ type: "A", data: router.address }])
using http = router.listenTcp(80, httpToFetch(request => fetch(request)))
```

Use `http://` in the guest. The handler reads one plaintext HTTP request per
connection and calls your function with an HTTPS Request derived from the
Host header. Browser cross-origin rules apply. This does not tunnel TLS.

## Fetch from a guest

After the guest starts listening on port 8080, pass its lease address to
`connect`. Each request opens one TCP connection. Aborting the request resets
that connection.

```js
import { fetchToHttp } from "lowland/network"

const handle = fetchToHttp(({ signal }) => router.connect(address, { port: 8080, signal }))
const response = await handle(new Request("http://app.test/status"))
console.log(await response.text())
```
