**A cheap system call takes a third of the time it did**: `getppid()` goes from 227 to 90 ns in Node, 244 to 93 in Chromium, 254 to 75 in Firefox and 320 to 92 in WebKit. `read()` and pipes take 30–50% less time. Starting programs, booting and the sqlite, Python and shell workloads stay within their spread.

**It costs punctual timers.** When a busy program sets a 10 ms timer, about 1 in 160 now arrives more than 1 ms later than the program's own system calls explain, against about 1 in 1,300 before. The extra delays are mostly between 1 and 15 ms. It also costs one more worker per machine, about 10 MB in Node.

## What changes

Nothing interrupts a busy task, so every entry to the kernel from user mode has to check whether a timer is due. Today each check reads the host's clock through a JavaScript import, which is most of the cost of a cheap system call.

This PR adds a timer thread: a worker of the kernel's own that belongs to no cpu. It sleeps until 500 µs before the earliest deadline armed on any cpu, then marks that deadline as due (`TIMER_DUE`, bit 63 of the deadline word). A system call reads the clock only while its cpu's deadline is marked, and otherwise pays one atomic load.

- `set_next_event` stores the deadline, bumps a sequence word, and wakes the thread if the new deadline is earlier than the one it sleeps for. The bump makes a thread that is about to sleep look again, so it cannot miss a deadline.
- Until the thread runs, or if it cannot start, every deadline counts as due. That is today's behaviour.
- Idle cpus still wait for their own deadline, and a wait for remote memory still reads the clock every time.

It adds and removes no host import: the thread starts through the existing `spawn_worker`.

## Open risk: a timer thread that wakes late

A busy program now gets its timer on time only if the host wakes the timer thread on time. The 500 µs lead hides a normal wake-up, not a slow one.

Timers that arrived more than 1 ms later than the interval between the program's system calls:

| Engine | `wasm` | This PR | Timers on each |
|---|---|---|---|
| Node | 13 (0.09%) | 85 (0.56%) | 15,120 |
| Chromium | 7 (0.07%) | 70 (0.69%) | 10,080 |

Of those, more than 7 ms later: Node 5 → 19, Chromium 3 → 19. The worst single timers were on `wasm`: 41 ms in Node and 20 ms in Chromium.

A kernel with tracing added shows where the time goes. Over 7,560 timers in Node, the thread marked 24 deadlines more than 1 ms after they had expired, by up to 8 ms. In 21 of the 24, the timer arrived within 0.6 ms of the mark. No deadline was lost.

Reading the clock on every Nth system call as well would not fix this for programs that make few system calls. A longer lead would hide more slow wake-ups, but bring back clock reads for that much longer before every deadline.

## Measurements

`wasm` 1924d3a0aac8 against this PR (71eb5440ef40) on top of it, with the host from distro main 2bcfdee1. The machine is a cloud VM with 4 cores and 8 threads, running nothing else. The guest has one cpu. Each engine had 10 rounds. Each round booted both kernels in a fresh process or browser, and the order alternated. Cells give the median of the 10 boots and [the lowest–highest boot]. Every script printed the same output on both kernels.

| Engine | Workload | `wasm` | This PR |
|---|---|---|---|
| Node | `getppid()` | 227 ns [218–279] | 90 ns [87–102] |
| Node | `read()` of 64 bytes from `/dev/zero` | 422 ns [394–526] | 262 ns [246–552] |
| Node | 64 bytes through a pipe, write and read | 1138 ns [1071–1338] | 752 ns [708–905] |
| Chromium | `getppid()` | 244 ns [224–294] | 93 ns [89–100] |
| Chromium | `read()` of 64 bytes from `/dev/zero` | 413 ns [406–443] | 262 ns [259–265] |
| Chromium | 64 bytes through a pipe, write and read | 1061 ns [1016–1165] | 678 ns [669–725] |
| Firefox | `getppid()` | 254 ns [238–292] | 75 ns [71–79] |
| Firefox | `read()` of 64 bytes from `/dev/zero` | 445 ns [429–499] | 280 ns [256–304] |
| Firefox | 64 bytes through a pipe, write and read | 1715 ns [1635–2156] | 1158 ns [1099–1504] |
| WebKit | `getppid()` | 320 ns [303–349] | 92 ns [84–101] |
| WebKit | `read()` of 64 bytes from `/dev/zero` | 534 ns [473–616] | 261 ns [244–524] |
| WebKit | 64 bytes through a pipe, write and read | 1596 ns [1451–1968] | 995 ns [816–1095] |

The configure-style script writes, searches and deletes a small C file 8 times, using `sed`, `grep`, `expr` and `tr`. The sqlite script inserts, indexes, groups and updates 40,000 rows. The Python script fills a dictionary, then hashes and parses JSON.

| Engine | Workload | `wasm` | This PR |
|---|---|---|---|
| Node | start a program that does nothing | 32.9 ms [28.6–46.0] | 34.0 ms [29.1–46.2] |
| Node | start `busybox true` | 39.4 ms [34.1–51.5] | 42.4 ms [32.8–51.6] |
| Node | start 200 programs in a row | 6.98 s [6.65–9.44] | 7.13 s [6.04–9.57] |
| Node | configure-style shell script | 4.74 s [3.93–5.39] | 4.33 s [3.96–5.67] |
| Node | sqlite script | 262 ms [237–368] | 240 ms [229–363] |
| Node | Python script | 396 ms [336–541] | 384 ms [358–558] |
| Node | `nanosleep()` of 50 µs | 210 µs [200–220] | 218 µs [210–245] |
| Node | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.3] | 1.2 ms [1.2–1.3] |
| Node | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.5] | 10.4 ms [10.2–10.5] |
| Node | boot until the agent answers | 1256 ms [1062–1407] | 1146 ms [1067–1523] |
| Chromium | start a program that does nothing | 19.0 ms [16.9–20.7] | 17.1 ms [16.0–20.4] |
| Chromium | start `busybox true` | 24.0 ms [22.3–28.3] | 23.6 ms [20.5–24.7] |
| Chromium | start 200 programs in a row | 3.92 s [3.49–4.05] | 3.85 s [3.38–4.00] |
| Chromium | configure-style shell script | 3.03 s [2.66–3.42] | 2.99 s [2.67–3.51] |
| Chromium | sqlite script | 260 ms [237–302] | 254 ms [237–260] |
| Chromium | Python script | 370 ms [344–445] | 350 ms [336–372] |
| Chromium | `nanosleep()` of 50 µs | 205 µs [195–225] | 210 µs [205–245] |
| Chromium | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.2] | 1.2 ms [1.2–1.2] |
| Chromium | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.4] | 10.3 ms [10.2–10.4] |
| Chromium | boot until the agent answers | 753 ms [675–892] | 747 ms [702–893] |
| Firefox | start a program that does nothing | 31.5 ms [28.6–38.1] | 32.7 ms [30.2–43.0] |
| Firefox | start `busybox true` | 45.1 ms [40.0–60.0] | 45.9 ms [39.3–53.7] |
| Firefox | start 200 programs in a row | 6.74 s [5.93–9.02] | 7.03 s [6.09–7.88] |
| Firefox | configure-style shell script | 4.96 s [4.14–5.52] | 5.19 s [4.45–5.56] |
| Firefox | sqlite script | 246 ms [203–305] | 254 ms [222–305] |
| Firefox | Python script | 343 ms [322–450] | 352 ms [295–400] |
| Firefox | `nanosleep()` of 50 µs | 200 µs [200–220] | 220 µs [220–260] |
| Firefox | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.3] | 1.2 ms [1.2–1.3] |
| Firefox | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.4] | 10.3 ms [10.2–10.4] |
| Firefox | boot until the agent answers | 1329 ms [1057–1585] | 1285 ms [1052–1646] |
| WebKit | start a program that does nothing | 25.0 ms [23.2–31.6] | 26.2 ms [20.7–30.2] |
| WebKit | start `busybox true` | 33.1 ms [29.1–41.1] | 35.0 ms [28.5–38.7] |
| WebKit | start 200 programs in a row | 4.83 s [4.13–5.96] | 4.97 s [4.37–5.92] |
| WebKit | configure-style shell script | 3.54 s [3.27–4.37] | 3.47 s [3.13–4.17] |
| WebKit | sqlite script | 230 ms [203–268] | 221 ms [201–252] |
| WebKit | Python script | 368 ms [344–505] | 366 ms [337–417] |
| WebKit | `nanosleep()` of 50 µs | 220 µs [180–260] | 220 µs [200–240] |
| WebKit | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.3] | 1.2 ms [1.2–1.3] |
| WebKit | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.5] | 10.3 ms [10.3–10.4] |
| WebKit | boot until the agent answers | 932 ms [779–1100] | 822 ms [780–1086] |

Memory of a booted, idle machine in Node, 6 boots each: 543 MB → 551–553 MB once settled. The peak during boot goes from 580 MB [575–636] to 647 MB [645–650].

**Timer delay.** A task sets a 10 ms `setitimer()` and computes, making one system call per interval. The table shows how long after its expiry the signal arrived, in ms: the median boot's p50 and p90, and the worst of all boots. Each boot has 100, 50, 30 and 30 timers for the four intervals. A delay of up to one interval is expected on both kernels.

| Engine | Interval | `wasm` p50 / p90 / max | This PR p50 / p90 / max |
|---|---|---|---|
| Node | 50 µs | 0.06 / 0.10 / 11.72 | 0.08 / 0.12 / 12.04 |
| Node | 500 µs | 0.22 / 0.45 / 0.66 | 0.26 / 0.49 / 14.73 |
| Node | 2000 µs | 0.24 / 0.70 / 2.11 | 0.43 / 0.89 / 3.33 |
| Node | 5000 µs | 0.19 / 0.61 / 5.10 | 0.25 / 0.67 / 10.85 |
| Chromium | 50 µs | 0.05 / 0.08 / 5.49 | 0.06 / 0.09 / 1.35 |
| Chromium | 500 µs | 0.17 / 0.40 / 0.63 | 0.19 / 0.39 / 10.50 |
| Chromium | 2000 µs | 0.17 / 0.51 / 2.25 | 0.18 / 0.34 / 4.26 |
| Chromium | 5000 µs | 0.18 / 0.52 / 5.61 | 0.21 / 0.48 / 5.08 |
| Firefox | 50 µs | 0.06 / 0.10 / 13.74 | 0.07 / 0.12 / 9.76 |
| Firefox | 500 µs | 0.20 / 0.43 / 5.84 | 0.24 / 0.47 / 3.40 |
| Firefox | 2000 µs | 0.15 / 0.34 / 3.54 | 0.25 / 0.53 / 8.20 |
| Firefox | 5000 µs | 0.20 / 0.55 / 22.20 | 0.28 / 0.84 / 4.94 |
| WebKit | 50 µs | 0.06 / 0.12 / 0.52 | 0.06 / 0.12 / 7.22 |
| WebKit | 500 µs | 0.18 / 0.35 / 0.64 | 0.23 / 0.46 / 0.74 |
| WebKit | 2000 µs | 0.16 / 0.36 / 2.14 | 0.28 / 0.53 / 2.88 |
| WebKit | 5000 µs | 0.17 / 0.46 / 5.16 | 0.21 / 0.57 / 7.98 |
## Tests

On this commit, with distro 8fe61076: the basic-init, kselftests, ltp, lowland, runner, busybox and rust-smoke checks pass, and so do the browser suites in Chromium, Firefox and WebKit. `basic-init-remote-memory` needed a second run: in the first, its test passed and then the `nix` command itself crashed.

#91 still works with it. Starting 20 programs on one cpu while the other computes takes 1.88 s [1.70–2.08] with this PR and 1.85 s [1.73–1.94] on `wasm` 6ef2b9e4596d, 8 runs each in Node.
