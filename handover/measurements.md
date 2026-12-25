# Measured for #709, in an orb with 4 CPUs and 8 GB

`main` is 9c96aed. The PR head is named where it matters.

- Speed, 12 MB, MB/s, median (range) of 9 alternating rounds, PR at c9f4e29. Raw: `speed-1.txt`.
  - guest to host: main 9.5 (8.1-10.7), PR 9.4 (7.7-10.5)
  - host to guest: main 9.6 (7.9-10.5), PR 9.5 (8.7-11.3)
  - guest to guest: main 7.7 (6.6-8.4), PR 7.7 (6.2-9.1)
- `wait.ts`, how long a TCP `connect()` waits:
  - guest never up: main 28.9 s, 79cdfdb 30.0 s, with the limit 30.0 s
  - ARP answered after 28.5 s and every SYN lost: main 28.9 s, 79cdfdb 58.0 s, with the limit 30.0 s
- `survive.ts`: an open connection still echoes after 32 s idle.
- `mac.ts`: a guest that takes another's MAC and IP address gets the host's connections to it, on main and in the PR.
  A guest with a new MAC address gets an ARP answer on main but no DNS; in the PR it gets neither.
- `inject.ts`: a reset with another guest's MAC address doesn't end a connection. One with the guest's own MAC address does.
  (Its labels name the last byte of the MAC address: 2 is the other guest, 3 the connection's own.)
- `edge.ts`: main and the PR differ only in ping and in a guest that changed its IP address, which can now use the host.
- `logs.tar.xz`: raw logs of the suites. The last Firefox run and `all.log` are from different commits; the Firefox run was stopped.
