# Handover: networking plan, after PR 4

**Goal.** Bring back the network API of #549 in ten PRs, each from today's `main`. The full text is the "Networking PR plan" document of Tom's planning thread; Lowland can find it.

**State**
- Merged: #704 (HTTP), #706 (TCP window), #707 (DHCP in the kernel), #708 (drivers), #709 (IPv4 host; head b8396b5, merged as b944c61).
- PR 5 (DNS) and PR 6 (new API) aren't started here. No code is unfinished. This branch adds only this file and `handover/`.
- PR 6 also needs `runtime/machine-values`. That branch and `runtime/machine-values-2` both exist; ask which one counts.

**Left, in order**
1. **PR 5, DNS server.** Take `network/dns.ts` from 91b3432669c1 (#500). It replaces the DNS code in `network.ts`. `resolveDns` becomes #549's `DnsResolver`: `(name, type) => records | undefined`, sync or async; `undefined` means no such name, a throw means the lookup failed. This breaks callers, so say so in the PR and CHANGELOG. Export `DnsResolver`, `DnsRecord` and `DnsRecordType`. `dnsServer` becomes public only in PR 6. Goal: `wget http://missing.example/` fails in about 0.2 s, not 5 s.
2. **PR 6, new API.** Export `ethernetNetwork`, `ipv4Host` (`listenTcp`, `bindUdp`, `forwardTcp`, `forwardUdp`), `dhcpServer`, `dnsServer`, `httpToFetch`, `fetchToHttp`, and `networkDevice(network, { macAddress, dhcp })` from `lowland/devices`. `dhcp: true` adds `ip=dhcp`. Delete `createNetwork`, `attach`, `ethernetDevice`, `hostFetchNetwork`, `guestFetchHandler` and the loopback alias. Move the switch out of `devices/net.ts`, and move low.land, the bridge's test page, `test/guest.ts` and the docs. `network/dhcp.ts` is in 91b3432669c1. The router stays 192.0.2.1.
3. PRs 7 to 10: `natNetwork()`; HTTP/1.0 without Host (#642); WebSockets; offload, only if measured faster.

**Decisions**
- Lowland, for DHCP in PR 6: the server starts before the guest boots; `ip=dhcp` is passed only when the network has a server; the host never answers "no address"; no `udhcpc`; a warning only if it costs a line or two outside the network card. If PR 6 needs any other API, ask Lowland first.
- Lowland, in #709: guests on one network trust each other, so ARP claims aren't checked; UDP to a guest that doesn't answer is dropped; ARP and SYN share one 30 s limit.
- Tom: optional kernel features go in `distro/by-name/linux/package.nix`; he settled the resolver's shape; only he merges.

**Traps**
- The host is smaller than #498's. It has no UDP broadcast, no reply to another address or MAC, no `forwardUdp`, no `listenTcp` and no subnet checks. `dhcpServer` needs the first two. DNS over TCP needs a TCP listener on port 53; today those connections go to `connectTcp`.
- `createNetwork()` finds a guest's port by the MAC address it gave out. PR 6 needs the switch to report the port, as #498's `AbortSignal` did; `ipv4_host()` already takes one. The alias is the `connectTcp` wrapper in `network_on()`.
- ARP entries last until the port closes. With DHCP, a changed address needs that solved.
- Keep main's `tcp.ts` and HTTP files; the old `tcp-flow.ts` loses data. Without a DHCP server, `ip=dhcp` holds the boot for almost 3 minutes.
- A failing guest test can hang until its timeout: close the machine before asserting.

**Commands**, from the repository root, after `nix run .#artifacts` and `nix develop -c pnpm -r build`:

    sh handover/run.sh node handover/wait.ts $PWD/packages/lowland      # the 30 s limit; survive.ts, edge.ts, mac.ts, inject.ts alike
    git worktree add --detach /tmp/main-wt <base>                       # to compare; it needs its own node_modules, *.wat.ts,
                                                                        # and packages/lowland/{agent.cpio,vmlinux.wasm}
    sh handover/run.sh bash handover/speed.sh 9 | tee speed.txt; python3 handover/median.py speed.txt
    nix build .#checks.x86_64-linux.lowland-check-tests-integration -L  # guest suite; run timing-sensitive suites alone

The scripts use `network_on()`, `attach()` and `createNetwork()`, which PR 6 deletes. Results are in `handover/measurements.md`. `move.py`, `change.py`, `body*.py`, `limit.patch` and `pr.md` only record how #709 was made.
