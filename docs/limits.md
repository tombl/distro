# Limits and security

What programs in a Lowland machine cannot do, what a machine protects, and
what it needs from a browser.

[Home](README.md) · [Recipes](recipes/README.md) · [API reference](reference/README.md)

## Programs

Programs must be compiled for 32-bit WebAssembly Linux. Existing x86 or Arm
binaries and container images do not run. The public repository has ports
such as Python, Git, SQLite and Vim, and
[Compile a program](recipes/software.md#compile-a-program) covers your own.

| Missing | Use instead |
| --- | --- |
| `fork()`, `vfork()` | `posix_spawn()`, `system()` or `popen()`. To run code in a child, call `clone()` with a function. Without `CLONE_VM` that works only from a single-threaded process, and fails with `EOPNOTSUPP` otherwise. |
| `mmap()`, `munmap()`, `mprotect()` | `malloc()` and `read()`. |
| `dlopen()`, shared libraries | Static linking. |
| systemd or OpenRC as PID 1 | Start services with `guest.spawn()`, or [boot your own init](recipes/machines.md#boot-without-the-guest-agent). |
| Servers that fork per connection, daemons that detach | The foreground, threaded or event-driven mode, such as `httpd -f`. |

The SDK answers configure checks for these with "no", so many programs pick a
fallback by themselves. Threads, signals, pipes, sockets, `epoll()`,
pseudoterminals and C++ exceptions work.

**Loops cannot be interrupted.** A program receives signals only when it makes
a system call. One stuck in a loop without system calls ignores even
`SIGKILL`, and keeps its CPU. With one CPU, everything else in the machine
stops. A thread that spins while waiting for another has the same effect, so
make it call `sched_yield()` or sleep. To enforce a deadline on code you do not
control, [stop the whole machine](recipes/programs.md#run-untrusted-code-with-a-deadline).

**Large programs start slowly.** The first run in a machine compiles the whole
program.

**Memory** is one budget, just under 4 GiB, that the kernel and every program
share. Set a smaller one with `bootMachine({ memory })`. `free`, `top`, cgroup
`memory.max` and the out-of-memory killer work as on any Linux machine, with
these differences:

- A program is charged for all the memory it has asked for, touched or not,
  and gives it back only when it exits. The smallest takes 8 MiB, most of it
  its stack.
- Each program can use at most 256 MiB, unless it was linked for more.
- A program that computes without making system calls can't be killed until it
  makes one. Until then, others that need its memory wait.
- Your browser or Node.js needs memory of its own, which the machine can't see.

Browsers also limit how much address space a tab can reserve, and each program
reserves its maximum when it starts. To make the guest refuse to start a
program that wouldn't fit, pass
`args: ["sysctl.vm.overcommit_memory=2", "sysctl.vm.overcommit_kbytes=…"]`.
Safari frees a finished program's memory about a second late, so leave room for
a few more.

## Security

**The machine is the boundary. Give each tenant its own.** Assume that a guest
program can do anything the worker it runs in can do, because a bug in the
JavaScript engine could let WebAssembly escape its limits. That worker holds
the whole kernel's memory. Users, namespaces and cgroups inside a machine
therefore do not separate people who don't trust each other. Machines share no
memory with one another.

A guest reaches your host only through the devices you attach:

- **Shared directories** give the guest the access their backend allows. A
  read-only mount is not enough, because the guest is root and can mount it
  again. Pass `readOnly` to `NodeFS`.
- **Disks** are read-only unless you open their storage with `writable: true`.
- **Networks** connect the guest to every other machine on the same switch. The
  Node proxies connect to anything your process can reach, including your
  local network. To restrict that, [check each connection](recipes/networking.md#restrict-outgoing-connections).
- **Program output, files and replies** from the guest are untrusted input.

A machine without a network card has no network outside itself, and one without
a shared directory cannot see your files.

## Storage

Linux keeps recent writes in memory. Call `await guest.fs.sync()` after writes
that matter, and `await guest.shutdown()` before you dispose of the machine.
Closing a tab or killing a machine can lose the rest.

A writable disk belongs to one machine at a time. In a browser, a second tab
that opens the same file gets a `NoModificationAllowedError`. Browsers can also
evict stored data. Call `navigator.storage.persist()` to ask them not to.

## Browsers and Node.js

Lowland needs a current Chrome, Firefox or Safari, or Node.js 24.20 or a later
24 release, or 26.7 or later.

In a browser, the page must be cross-origin isolated. Serve it with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Check `crossOriginIsolated` in the console. If it is `false`, look at the
headers of the document itself, not its scripts. An isolated page cannot load
images, scripts or frames from other origins unless their servers opt in, and
sign-in popups that use `window.opener` stop working. If that matters, isolate
only the pages that boot machines.

- Serve the package from your own origin. A CDN copy fails with a
  `SecurityError`, because workers cannot start from another origin.
- Safari does not support `await using` yet, so compile it or call
  `await machine.close()` in a `finally` block. TypeScript compiles it to code
  that needs `Symbol.asyncDispose`, which Safari before 27.3 and Firefox before
  141 lack: load your own polyfill before `lowland`. esbuild's needs none.
- A guest reaches the web through `fetch()`, so cross-origin rules apply, and
  the guest must use `http://` URLs. The page adds TLS on the way out.
