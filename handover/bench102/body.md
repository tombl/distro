**A cheap system call takes about a third of the time it did**: `getppid()` goes from 224 to 88 ns in Node, 238 to 93 in Chromium, 241 to 73 in Firefox and 322 to 91 in WebKit. `read()` and pipes take 30–50% less time. Starting programs, booting and the sqlite, Python and shell workloads stay within their spread.

**It costs punctual timers.** When a busy program sets a 10 ms timer, about 1 in 220 now arrives more than 1 ms later than the program's own system calls explain, against about 1 in 1,300 before. Most of the extra delays are between 1 and 15 ms. It also costs one more worker per machine, about 10 MB in Node.

## What changes

Nothing interrupts a busy task, so every entry to the kernel from user mode has to check whether a timer is due. Today each check reads the host's clock through a JavaScript import, which is most of the cost of a cheap system call.

This PR adds a timer thread: a worker of the kernel's own that belongs to no cpu. It sleeps until 500 µs before the earliest deadline armed on any cpu, then marks that deadline as due (`TIMER_DUE`, bit 63 of the deadline word). A system call reads the clock only while its cpu's deadline is marked, and otherwise pays one atomic load.

- `set_next_event` stores the deadline, bumps a sequence word, and wakes the thread if the new deadline is earlier than the one it sleeps for. The bump makes a thread that is about to sleep look again, so it cannot miss a deadline.
- Until the thread runs, or if it cannot start, every deadline counts as due. That is today's behaviour.
- Idle cpus still wait for their own deadline, and a wait for remote memory still reads the clock every time.

It adds and removes no host import: the thread starts through the existing `spawn_worker`.

## Open risk: a timer thread that wakes late

A busy program now gets its timer on time only if the host wakes the timer thread on time. The 500 µs lead hides a normal wake-up, not a slow one.

Timers that arrived later than the interval between the program's system calls explains, out of 15,120 in Node (12 boots) and 10,080 in Chromium (8 boots) on each kernel. Brackets give the fewest and most in one boot, which has 1,260 timers:

| Engine | Later by | `wasm` | This PR |
|---|---|---|---|
| Node | more than 1 ms | 12, 0.08% [0–5] | 88, 0.58% [1–24] |
| Node | more than 3 ms | 4 [0–2] | 53 [0–14] |
| Node | more than 7 ms | 2 [0–1] | 19 [0–6] |
| Node | at worst | 18.8 ms | 24.0 ms |
| Chromium | more than 1 ms | 8, 0.08% [0–2] | 28, 0.28% [0–12] |
| Chromium | more than 3 ms | 7 [0–2] | 19 [0–10] |
| Chromium | more than 7 ms | 7 [0–2] | 11 [0–5] |
| Chromium | at worst | 19.8 ms | 35.9 ms |

The same test on the previous base (`wasm` 1924d3a0aac8) gave 13 → 85 in Node and 7 → 70 in Chromium for more than 1 ms.

A kernel with tracing added, on that previous base, shows where the time goes. Over 7,560 timers in Node, the thread marked 24 deadlines more than 1 ms after they had expired, by up to 8 ms. In 21 of the 24, the timer arrived within 0.6 ms of the mark. No deadline was lost.

Reading the clock on every Nth system call as well would not fix this for programs that make few system calls. A longer lead would hide more slow wake-ups, but bring back clock reads for that much longer before every deadline.

## Measurements

This branch sits on `wasm` 73007266fbf7. The system call and timer rows were measured on 396bee589df8, one merge earlier: #151, which changes only ramfs and `include/linux/fs.h`. The whole-program and memory rows are from 1924d3a0aac8, before that. The patch is the same on all three.

The machine is a cloud VM with 4 cores and 8 threads, running nothing else. The guest has one cpu. Each engine had 10 rounds. Each round booted both kernels in a fresh process or browser, and the order alternated. Cells give the median of the 10 boots and [the lowest–highest boot].

**System calls**, `wasm` 396bee589df8 against this PR on top of it, with the host from https://github.com/tombl/distro/pull/564 (9b0b7237):

| Engine | Workload | `wasm` | This PR |
|---|---|---|---|
| Node | `getppid()` | 224 ns [219–235] | 88 ns [86–90] |
| Node | `read()` of 64 bytes from `/dev/zero` | 413 ns [403–463] | 253 ns [248–270] |
| Node | 64 bytes through a pipe, write and read | 1150 ns [1079–1285] | 753 ns [714–919] |
| Chromium | `getppid()` | 238 ns [228–249] | 93 ns [92–105] |
| Chromium | `read()` of 64 bytes from `/dev/zero` | 416 ns [405–450] | 264 ns [255–299] |
| Chromium | 64 bytes through a pipe, write and read | 1045 ns [1019–1233] | 689 ns [682–748] |
| Firefox | `getppid()` | 241 ns [228–260] | 73 ns [71–77] |
| Firefox | `read()` of 64 bytes from `/dev/zero` | 459 ns [424–522] | 267 ns [259–320] |
| Firefox | 64 bytes through a pipe, write and read | 1672 ns [1537–1838] | 1155 ns [1125–1241] |
| WebKit | `getppid()` | 322 ns [299–356] | 91 ns [86–97] |
| WebKit | `read()` of 64 bytes from `/dev/zero` | 551 ns [471–601] | 262 ns [240–336] |
| WebKit | 64 bytes through a pipe, write and read | 1573 ns [1489–1682] | 1023 ns [916–1172] |

**Timer delay**, same kernels. A task sets a 10 ms `setitimer()` and computes, making one system call per interval. The table shows how long after its expiry the signal arrived, in ms: the median boot's p50 and p90, and the worst of all boots. Each boot has 100, 50, 30 and 30 timers for the four intervals. A delay of up to one interval is expected on both kernels.

| Engine | Interval | `wasm` p50 / p90 / max | This PR p50 / p90 / max |
|---|---|---|---|
| Node | 50 µs | 0.06 / 0.10 / 6.34 | 0.08 / 0.14 / 5.99 |
| Node | 500 µs | 0.20 / 0.48 / 8.46 | 0.26 / 0.50 / 0.82 |
| Node | 2000 µs | 0.21 / 0.73 / 6.42 | 0.23 / 0.47 / 2.29 |
| Node | 5000 µs | 0.21 / 0.75 / 5.13 | 0.22 / 0.75 / 5.54 |
| Chromium | 50 µs | 0.06 / 0.11 / 15.81 | 0.07 / 0.11 / 12.06 |
| Chromium | 500 µs | 0.20 / 0.45 / 1.11 | 0.22 / 0.47 / 6.52 |
| Chromium | 2000 µs | 0.21 / 0.73 / 2.16 | 0.19 / 0.45 / 7.30 |
| Chromium | 5000 µs | 0.25 / 0.77 / 5.23 | 0.24 / 0.57 / 5.44 |
| Firefox | 50 µs | 0.06 / 0.11 / 27.38 | 0.08 / 0.14 / 13.72 |
| Firefox | 500 µs | 0.17 / 0.47 / 9.32 | 0.29 / 0.48 / 18.02 |
| Firefox | 2000 µs | 0.18 / 0.92 / 13.30 | 0.33 / 1.10 / 46.26 |
| Firefox | 5000 µs | 0.24 / 0.89 / 14.92 | 0.26 / 1.71 / 45.40 |
| WebKit | 50 µs | 0.06 / 0.15 / 0.58 | 0.08 / 0.18 / 5.90 |
| WebKit | 500 µs | 0.23 / 0.38 / 12.00 | 0.28 / 0.49 / 22.56 |
| WebKit | 2000 µs | 0.20 / 0.43 / 2.14 | 0.41 / 1.12 / 13.00 |
| WebKit | 5000 µs | 0.23 / 0.64 / 5.24 | 0.39 / 1.15 / 22.56 |
**Whole programs**, measured on the previous base: `wasm` 1924d3a0aac8 against the same patch on top of it, with the host from distro main 2bcfdee1. Every script printed the same output on both kernels. The configure-style script writes, searches and deletes a small C file 8 times, using `sed`, `grep`, `expr` and `tr`. The sqlite script inserts, indexes, groups and updates 40,000 rows. The Python script fills a dictionary, then hashes and parses JSON.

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

**Memory** of a booted, idle machine in Node, also on the previous base, 6 boots each: 543 MB → 551–553 MB once settled. The peak during boot goes from 580 MB [575–636] to 647 MB [645–650].

## Tests

On this commit, with the host from https://github.com/tombl/distro/pull/564: the first 25 basic-init checks pass, from `auxv` to `exec-args`. The rest have not run on it yet.

The same patch on 1924d3a0aac8, with distro 8fe61076, passed the full set: the basic-init, kselftests, ltp, lowland, runner, busybox and rust-smoke checks, and the browser suites in Chromium, Firefox and WebKit. `basic-init-remote-memory` needed a second run there: in the first, its test passed and then the `nix` command itself crashed.

#91 still works with it, also measured on that base. Starting 20 programs on one cpu while the other computes takes 1.88 s [1.70–2.08] with this PR and 1.85 s [1.73–1.94] on `wasm` 6ef2b9e4596d, 8 runs each in Node.
