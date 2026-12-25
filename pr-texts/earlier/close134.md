Closing this: `cpu.max` doesn't slow a program that only computes. I limited two programs to 20% of a CPU:

| Program | On `wasm` | On `fix/interrupt-user-mode` |
| --- | --- | --- |
| Reads the clock in a loop | used 21% | used 21% (3 runs) |
| Counts in a loop, without system calls | used 99%, never held back | used 98 to 99%, held back 33 to 41 times (3 runs) |

The kernel can't interrupt user code. On `fix/interrupt-user-mode` the scheduler does hold the counting program back and gives the guest's CPU to others, but the program keeps running in its own worker on the host.

It would have cost 29.7 KB with Brotli, or 9.3 KB on top of https://github.com/tombl/linux/pull/90. The branch `config/cgroup-cpu` stays, for limits on programs that make system calls.
