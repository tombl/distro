Guests can now ping the host at 192.0.2.1. On main, `ping 192.0.2.1` loses every packet.

The rest of this PR prepares the new network API. `network.ts` held a whole IPv4 stack in one closure. That stack is now a host of its own in `network/ipv4.ts`, and `createNetwork()` is a thin layer on top. The public API doesn't change.

**What changes**
- The first commit only moves code: ARP, IPv4 and UDP get their own files, as TCP did in #604. Review it with `--color-moved`.
- The host finds guests by ARP, not in a table of attachments. A TCP connection belongs to the switch port that its segments come from, and ends when that port closes.
- `devices/net.ts` is untouched, so the switch still doesn't say which port sent a frame. `createNetwork()` gives every guest its MAC address, so it looks the port up by that.
- The host passes on TCP connections to its own address like any other. `createNetwork()` turns 192.0.2.1 into 127.0.0.1 for `connectTcp`. That is temporary, until hosts can listen on a port.

**Proof:** the tests boot Linux.
- Three new tests. One pings the host, with small packets and with packets of three fragments. The other shuts down one of two guests: its connections to and from the host end, and the other guest's keep working. It fails if the host doesn't end them. The third writes to a UDP channel before the guest is up and again after: the first datagram is lost, the later one is answered.
- The existing network tests pass unchanged.
- A script that is not in the PR ran the same steps on main and here: connecting to an unknown address, 6 seconds before the guest boots, and while the network closes; DNS; and a reset sent from another guest's port. Of these, only the ping and the first limit below differ.
- TCP is as fast as on main. These are MB/s for 12 MB, as medians (ranges) of 9 alternating rounds:

| | main | this PR |
|---|---|---|
| guest to host | 9.5 (8.1-10.7) | 9.4 (7.7-10.5) |
| host to guest | 9.6 (7.9-10.5) | 9.5 (8.7-11.3) |
| guest to guest | 7.7 (6.6-8.4) | 7.7 (6.2-9.1) |

All of CI's checks pass in a cloud VM with 4 CPUs, including the browser tests in Chromium, Firefox and WebKit. The speeds were measured before #708 merged.

**Limits**
- A guest that gives itself another IP address can now open connections through the host. On main, the host ignored them.
- A guest can claim another guest's address with ARP, and then gets the connections that the host opens to it. That isn't new in kind: on main, a guest that takes another's MAC and IP address gets them too, which I tested. The docs for `createNetwork()` now say that guests on one network trust each other, and that separate networks keep them apart.
- A guest that changes its MAC address gets no answer from the host at all, because `createNetwork()` knows its port only by that address. On main the host still answered its ARP requests, but DNS already timed out and its TCP connections were ignored.
- A UDP write to a guest whose network isn't up waits until the guest answers ARP, for up to 30 seconds, and then drops the datagram. On main the datagram was lost at once.
- `connect()` over TCP gives up after 30 seconds, on main after 29. That one limit covers both the ARP answer and the guest accepting. With ARP answered after 28.5 seconds and every SYN lost, it took 30.0 seconds. No test in the PR covers this, because it would take 30 seconds to run.

Look hardest at `forget_port()` in `ipv4.ts` and `resolve()` in `arp.ts`.
