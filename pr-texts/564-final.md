Fixes two ways a guest's clock was wrong.

- **It started late.** Until late in boot, Linux kept time by counting ticks, and most ticks don't arrive during boot. So the guest started about as far behind as its boot took. It now uses the host's clock from the start.
- **It fell behind when a laptop slept,** in Chrome and Firefox. They stop `performance.now()` while a macOS or Linux host sleeps ([hr-time issue](https://github.com/w3c/hr-time/issues/115)), and the guest's clock is built on it. The guest now compares it with `Date.now()` about once a second, and steps forward if it is a second or more behind.

**The sleep was only simulated.** The test moves `Date.now()` forward by an hour. Nobody has tried this on a laptop that really slept, or across a sleep in Safari.

This is the host's half, with two Node tests, and the pin that needs it. It adds no Nix checks.

**The pin** moves `wasm` from 6ef2b9e4596d to 396bee589df8. It brings the clock's kernel half, https://github.com/tombl/linux/pull/132, and everything else merged since:

| Kernel change | What a user sees |
| --- | --- |
| https://github.com/tombl/linux/pull/161 | `ps`, `top`, `getrusage()` and `/proc/PID/status` show how much memory each process has. Its Node test follows in its own PR. |
| https://github.com/tombl/linux/pull/160 | A tmpfs honours `size=`, by default half of memory. A full one gives `No space left on device`, where the kernel used to kill programs. `df` shows it. |
| https://github.com/tombl/linux/pull/171 | Reading a sparse file on a tmpfs no longer uses memory for its holes. |
| https://github.com/tombl/linux/pull/119 | A smaller kernel, without code that nothing uses. |
| https://github.com/tombl/linux/pull/118 | Nothing: it changes a comment, so the changelog leaves it out. |

**Host imports:** adds one, `kernel.get_wall_msec`, and removes none. It returns `Date.now()`. The logic that compares the clocks and steps forward is in the kernel. The pin also needs `user.memory_size`, which main has since https://github.com/tombl/distro/pull/694.

**Size:** the kernel is 176 KB smaller to download, all from https://github.com/tombl/linux/pull/119; the other changes add a little.

| Kernel | Raw | Brotli |
| --- | --- | --- |
| main's | 6,299,284 | 1,702,337 |
| This | 5,620,793 | 1,525,775 |

The clock check doesn't wake an idle machine.

**Proof:** two new guest tests, run on three kernels:

| Kernel | Starts with the host's time | After the host slept an hour |
| --- | --- | --- |
| main's, before this | 1.3 s behind | not reached, because it starts late |
| With only the first fix | yes | an hour behind |
| With both | yes | catches up |

The rows ran before this pin: the first two on main before https://github.com/tombl/distro/pull/700, the last with the clock as its only kernel change. With this pin on today's main, every check passes in an orb, among them all 140 guest tests, the runner tests, and the browser tests in Chromium, Firefox and WebKit.

**Risks:**
- If somebody sets the host's clock forward by a second or more, the guest follows. It never follows backwards.
- `CLOCK_BOOTTIME` still doesn't count the sleep, so timers and uptime don't either.
- The host already keeps Safari right after a sleep (https://github.com/tombl/distro/pull/675), so there the guest should find nothing to do. No test covers a sleep in Safari.
- Several tmpfs mounts can still take all of memory together, since each has its own limit.
- A process's memory is the size of its WebAssembly memory, which includes pages it never touched and never goes down.
