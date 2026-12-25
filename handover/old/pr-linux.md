A program in a loop without system calls can now be killed, and no longer keeps its CPU from everything else. Before, `kill -9` did nothing to it, and `sync`, other tasks of that CPU and anything that needs an RCU grace period hung.

**How it works.** A worker in user code uses nothing of the kernel's, so another worker can be its task for a while. That worker takes the interrupts of the task's CPU, lets the scheduler run others there, then hands the task back or runs its exit. SIGKILL starts this at once. For a CPU that has ignored its tick for 100 ms, a watchdog worker does. The argument why no two workers ever have the task is at the top of `user_mode.c`.

The first commit stands alone. It makes enabling interrupts cheaper, which pays for the cost the second adds to each system call.

**What still can't be interrupted**
- A signal handler runs at the program's next system call, so never in such a loop.
- SIGSTOP and Ctrl-Z also wait for the next system call.
- In Safari, the program dies in the guest but its loop runs on in the host, see below.

**Risks**
- It needs two new host imports, `kernel.worker_id` and `kernel.end_worker`, and removes the `clear_siginfo` export. So the kernel pin and the host code (@DISTRO@) must land together.
- A loop runs on while others have its CPU, so a guest can use more of the host's cores than it has CPUs.
- WebKit can't stop a loop in Wasm (https://bugs.webkit.org/show_bug.cgi?id=328618, open, with a proposed fix). The worker keeps a core and its memory until the page closes. If another process shares that memory, such as a `vfork()` parent, the killed task never finishes exiting there and its parent keeps waiting.
- A killed `CLONE_VM` process whose memory lives on doesn't clear its `CLONE_CHILD_CLEARTID` word or release robust futexes.

**Order.** #91, then #163 with https://github.com/tombl/distro/pull/608, then this. All three change `irq.c`, and #163's limit on long sleeps must also cover the new workers here, or the Safari hang it fixes comes back through them. A trial merge is on `trial/91-163-interrupt-user-mode`. It compiles and hasn't been booted.

**It needs #93**, which is on `wasm`. Without #93, Firefox drops the first message to a new thread's worker when its process ends at once, the thread never runs, and RCU stalls. The new Firefox test in @DISTRO@ failed that way on main's older kernel.

**Proof.** The tests are in @DISTRO@, which runs this change on main's older kernel plus #93, and has the measurements. This branch itself I ran in Node only, with the host code of https://github.com/tombl/distro/pull/613 and @DISTRO@ together: `kill -9`, Ctrl-C, `timeout`, two loops on two CPUs, threads that spin for each other, and files written before a kill all pass. The branch is based on be70ec941bbf and merges cleanly with the two commits that `wasm` has got since.

Replaces #131, which was written before #93, #110 and #150. No other project had a fix to take: [joelseverin/linux-wasm](https://joelseverin.github.io/linux-wasm) lists this as a limitation.
