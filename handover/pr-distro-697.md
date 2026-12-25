**The kernel pin here is temporary.** It points at the head of https://github.com/tombl/linux/pull/169, and moves to `wasm` once that PR is merged. It also brings in https://github.com/tombl/linux/pull/151, which makes `O_DIRECT` work.

A guest program that loops without system calls can now be ended. On main, `kill -9`, Ctrl-C, `timeout` and Python's `subprocess.run(timeout=2)` all hang on one, and so do `sync`, shutdown and everything else that needs its CPU.

This pins https://github.com/tombl/linux/pull/169 and adds its host half. Each worker gets a name, so that the kernel can say which one a killed task left behind, and the page ends that worker. The page must know when none of its code can run any more, because the memory it writes to may be used again. A browser doesn't report that, so each worker holds a web lock, which it loses only when it has ended.

## The interface between kernel and host

It adds two host imports and removes one export, so the two halves must land together:

| | Name | What it does |
|---|---|---|
| Import, added | `kernel.worker_id` | Gives a worker its name |
| Import, added | `kernel.end_worker` | Ends another worker, whatever it runs, and says when none of its code can run any more |
| Export, removed | `clear_siginfo` | The kernel now does this itself |

## Every case that hung now ends

Each ran in a real guest, on the kernel main pinned before #613. Main was run in Node only. WebKit here is Playwright's build on Linux, not Safari itself.

| Case | main, Node | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|---|
| `kill -9` on a C loop, 1 and 2 CPUs | hangs | ends | ends | ends | ends |
| Ctrl-C on a C loop | hangs | 9 ms | 3 ms | 105 ms | 6 ms |
| `subprocess.run(["busy"], timeout=2)` | hangs | 2.05 s | 2.12 s | 2.17 s | 2.10 s |
| `timeout 2 busy` | hangs | ends | ends | ends | ends |
| Two loops on two CPUs: `ls`, `sync`, then kill both | hangs | ends | ends | ends | ends |
| 2 threads take turns by spinning, 1 CPU | hangs | 160 ms | 300 ms | 326 ms | 268 ms |
| 3 threads take turns by spinning, 2 CPUs | hangs | 180 ms | 373 ms | 316 ms | 372 ms |
| Model of OCaml's threads¹, 1 CPU | hangs | 4.5 s | 4.7 s | 4.8 s | 4.4 s |
| Model of OCaml's threads¹, 2 CPUs | hangs | 5.3 s | 4.6 s | 4.4 s | 4.5 s |
| Model of OCaml's threads¹, 4 CPUs | 2.0 s | 2.0 s | 2.0 s | 2.1 s | 2.1 s |
| Files written before the kill are there after a shutdown | hangs | yes | yes | yes | yes |

¹ In C: two threads that share one lock spin for each other's turn, and a third asks for the lock every 50 ms. It hangs and passes on main like the OCaml program did, which I did not run itself.

A host that forwards a signal gets its answer too: `child.kill("SIGTERM")` on a loop ends it in 39 ms, and on main is still waiting after 10 s.

`poweroff` works again as well. Since #700 the guest's PID 1 waits for every process to end first, so on main one program that computes and ignores SIGTERM holds it up for ever. The new test for that passes with this change, and times out on main with one CPU and with two.

## What still can't be interrupted

- A signal handler runs at the program's next system call, so never in such a loop.
- SIGSTOP and Ctrl-Z also wait for the next system call.
- Safari can't stop a loop in Wasm (https://bugs.webkit.org/show_bug.cgi?id=328618, open, with a proposed fix). The program is gone from the guest, but its worker keeps a host core and its memory until the page closes.

Host cores still used after a kill:

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| 3 s after killing one loop | 0.00 | 0.06 | 1.04 |
| 3 s after killing a second | 0.00 | 0.02 | 2.05 |
| After the machine closed | 0.00 | 0.00 | 2.04 |
| After the page closed | 0.00 | 0.03 | 0.00 |

Firefox's idle guest used 0.24 cores in the same run, so its values are noise.

## Cost to normal programs

Medians, main → this change. Node ran 7 times each, the browsers 5, alternating. I measured this before rebasing onto today's main, so on the old base for both sides. The spread between runs is as large as most differences.

| | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| Boot, ms | 1663 → 1673 | 2638 → 2640 | 3089 → 3187 | 2594 → 2553 |
| System call (`getppid`), ns | 366 → 368 | 691 → 690 | 420 → 416 | 467 → 434 |
| 64 B through a pipe, ns | 1440 → 1319 | 2028 → 1985 | 1943 → 1888 | 1784 → 1747 |
| Read 4 KiB, ns | 1337 → 1193 | 2242 → 2247 | 654 → 661 | 566 → 585 |
| Signal and its handler, ns | 2987 → 2787 | 3783 → 3678 | 4482 → 4552 | 3189 → 2831 |
| Two processes over a pipe and back, µs | 109 → 107 | 106 → 105 | 166 → 170 | 96.0 → 95.2 |
| Start and join a thread, ms | 32.9 → 31.5 | 58.7 → 59.5 | 68.8 → 70.7 | 58.9 → 61.4 |
| Start a program and wait, ms | 35.2 → 34.7 | 61.9 → 62.3 | 73.9 → 74.2 | 65.6 → 67.1 |
| One thread computes, ms | 1395 → 1384 | 1396 → 1392 | 1410 → 1370 | 609 → 613 |
| Two threads compute, ms | 2061 → 2422 | 2448 → 2156 | 1459 → 1457 | 673 → 687 |
| 30 programs from a shell, ms | 2522 → 2528 | 4095 → 4223 | 4816 → 4762 | 4227 → 4295 |
| gzip, ms | 310 → 330 | 469 → 475 | 600 → 623 | 535 → 503 |
| Python, ms | 875 → 934 | 937 → 1008 | 1079 → 1099 | 1043 → 966 |
| Host CPU for a whole run, ms | 22413 → 22907 |  |  |  |
| Peak host memory, MB | 859 → 885 |  |  |  |

<details><summary>Lowest and highest run</summary>

| | Node | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| Boot, ms | 1541–1810 → 1583–1821 | 2501–2698 → 2627–2804 | 3065–3189 → 2984–3628 | 2482–2672 → 2469–2644 |
| System call (`getppid`), ns | 344–413 → 276–530 | 610–821 → 669–795 | 395–490 → 361–496 | 396–494 → 392–446 |
| 64 B through a pipe, ns | 1300–1825 → 1282–1567 | 1872–2337 → 1943–2098 | 1835–1955 → 1778–2086 | 1657–1978 → 1631–1832 |
| Read 4 KiB, ns | 1227–1500 → 1169–2048 | 2130–2720 → 2198–2403 | 569–800 → 573–806 | 550–711 → 522–792 |
| Signal and its handler, ns | 2770–3238 → 2703–3291 | 3585–3844 → 3624–3752 | 4437–4839 → 4472–4884 | 2939–3366 → 2819–3570 |
| Two processes over a pipe and back, µs | 104–116 → 106–120 | 99.9–111 → 101–109 | 161–181 → 166–181 | 90.9–111 → 90.7–100 |
| Start and join a thread, ms | 30.7–37.9 → 28.8–33.8 | 57.1–60.3 → 58.9–60.4 | 67.2–71.7 → 68.4–71.9 | 58.2–61.5 → 60.0–62.6 |
| Start a program and wait, ms | 33.0–38.8 → 31.9–39.4 | 58.9–62.7 → 60.7–64.3 | 70.4–77.9 → 71.4–74.9 | 63.2–68.8 → 64.5–68.3 |
| One thread computes, ms | 1370–1407 → 1374–1398 | 1373–1433 → 1370–1414 | 1370–1445 → 1366–1407 | 608–624 → 610–630 |
| Two threads compute, ms | 1383–2369 → 1375–3587 | 2305–2552 → 2118–2221 | 1448–1494 → 1441–1572 | 670–690 → 675–710 |
| 30 programs from a shell, ms | 2222–2753 → 2273–2750 | 4008–4215 → 4066–4348 | 4655–4933 → 4741–5000 | 4183–4282 → 4186–4332 |
| gzip, ms | 297–353 → 306–372 | 451–479 → 458–497 | 593–624 → 593–673 | 487–609 → 489–506 |
| Python, ms | 824–1078 → 804–1042 | 879–1005 → 971–1128 | 1028–1234 → 1037–1143 | 928–1068 → 923–1053 |
| Host CPU for a whole run, ms | 20167–22945 → 20512–25293 |  |  |  |
| Peak host memory, MB | 850–868 → 867–905 |  |  |  |

</details>


**Starting a thread** takes 2.5 ms longer in WebKit, 1.9 ms in Firefox and 0.8 ms in Chromium. Each worker now asks for a web lock first, which is probably why. Node doesn't use one and shows no cost.

**Python in Chromium** looked 7.6% slower in that table, so I measured it again on the rebased code, 20 pages each, alternating. The medians are 1.5% and 2.7% higher, and most runs overlap. So the cost is at most a few percent, and may be none.

| Python in Chromium, ms | main | this change |
|---|---|---|
| First run in a page, median (middle half) | 952 (889–1001) | 966 (884–1088) |
| Runs 2 to 4, median (middle half) | 854 (824–871) | 877 (826–922) |

**Two threads that compute** are up to 17% slower in Node and 12% faster in Chromium. This comes from V8, not from interrupts: a build that never interrupts is as slow (2.36 s, against 2.43 s with the change and 2.13 s on main, 30 runs each). Adding one to four unused JavaScript stack frames to main moves it between 2.13 and 2.43 s, and with `--no-wasm-dynamic-tiering` both sides take 1.43 s. So it depends on when V8 optimises the loop and on how deep the stack is. I don't know why the stack depth matters.

## Risks

- The kernel and host halves must land together.
- In Safari, a loop that can't be stopped may also hold up the whole page: WebKit collects garbage with threads that all workers share. A program that computes can already do that on main, but a killed one now lasts until the page closes. I didn't see it happen: after 0, 2 and 5 killed loops in WebKit, starting 300 programs took 22.9, 23.6 and 28.8 s on 8 cores, and the page never stopped responding for more than 34 ms.
- A loop runs on while others have its CPU, so a guest can use more of the host's cores than it has CPUs.
- Ending a worker this way skips the wait from #607 that keeps Safari before 27.3 from crashing when a memory grows as a worker ends. I grew the kernel's memory while killed programs ended, in two runs of about 30 kills, and the page didn't crash. That is too few to rule it out.
- A browser refuses web locks to a page whose user blocks cookies. Kills still work there, but the kernel never learns that the worker ended. So a killed program whose memory another one still uses never finishes exiting.
- #600 made calls wait for a guest that computes, and its test expected them to stay blocked. They are answered now, so the test expects that.
- A WebKit page that opens and closes many guests sometimes stops for good. That happened on 1 of 72 pages on main and on 1 of 72 with this change, so nothing shows that this PR causes it, but it is too few to rule out a small difference. I inspected main's page only. Its garbage collection seems stuck, which https://github.com/tombl/linux/pull/163 may fix.

## The Firefox failure

On the kernel main pinned before #613, the new Firefox test hung in its "exit-race" step, and RCU reported a stall. When a process ends just after it starts a thread, Firefox drops the first message to the new thread's worker, so the thread never runs. https://github.com/tombl/linux/pull/93 fixes that, and main has it since #613. With it, all 100 rounds pass.

## Order

This lands with https://github.com/tombl/linux/pull/169. https://github.com/tombl/linux/pull/163 with https://github.com/tombl/distro/pull/608 comes later. #163 and #169 change the same code in `irq.c`, and #163's limit on sleeps must also cover the new workers here. https://github.com/tombl/linux/pull/102 conflicts with the kernel half too. Whichever lands second resolves that.

## Checks

This adds no Nix checks, C programs or test disks. The loops in the tests are BusyBox's `awk`, on images that already exist.

| Where | What it checks | This change | main at ea113ba |
|---|---|---|---|
| Node, 3 tests | SIGKILL, SIGTERM and SIGINT end a loop; the guest still answers, syncs, drops caches and unmounts on one busy CPU; `poweroff` finishes | pass | time out after 30 s |
| Chromium, Firefox and WebKit, 2 tests each | SIGKILL, SIGTERM and `timeout` end a loop; 30 kills race with system calls; other programs run beside two loops on one CPU | pass | time out after 60 s |

BusyBox can't do some cases, so two C programs with them wait on branch `tests/interrupt-user-mode-49c9f86` until #691:

- a process with a spinning thread that is killed, exits or calls exec
- a loop inside a signal handler
- a wait without a system call
- a killed process whose memory another one still uses (not in WebKit, which can't stop a loop)
- the race between a new thread and the end of its process (100 rounds, 5 in WebKit)

FILL IN FROM RUN 3: each case passed or failed, per engine, and the date. Commits: linux#169 6f199a7302d2 on `wasm` 73007266fbf7, distro#697 49c9f86f7fd2, C cases 12bb23734c59.

Replaces #563, which was written before #580.

