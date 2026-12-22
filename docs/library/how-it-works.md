# How it works

[Library](README.md) · [Manual](../README.md)

A machine is an ordinary Linux kernel, compiled to WebAssembly and run by your JavaScript
engine. None of this is needed to use Lowland, but it explains why the rest of the guide's
caveats exist.

## The kernel

Linux supports many processor architectures. Lowland adds one more, `wasm`, to a fork of the
kernel. The kernel is built for this architecture like any other and produces a single
WebAssembly module, `vmlinux.wasm`, which ships in the `lowland` package.

Where a kernel for real hardware would use privileged instructions, this kernel calls
functions that JavaScript provides as WebAssembly imports. For example, it calls an import to
start a worker, to read the time, or to notify a device. The architecture has no memory
management unit, so the kernel is built without virtual memory.

## Workers and CPUs

Every kernel task runs in its own worker. In a browser these are Web Workers, and in Node.js
they are `worker_threads`. This includes each thread of each user program, and the kernel's
own threads. A worker runs kernel code and, for a user task, that program's code as well.

The `cpus` option sets how many virtual CPUs the machine has. A virtual CPU
is not a thread. It is a token that workers pass between them, and a worker runs only while it
holds one. When the scheduler switches from one task to another, the current worker hands its
CPU to the next task's worker and then waits until it is given a CPU again. The number of CPUs
is therefore the number of tasks that can run at the same time.

The kernel cannot interrupt WebAssembly code that is running. A task keeps its CPU until it
calls into the kernel, for example with a system call.

## Memory

The kernel's physical memory is one shared `WebAssembly.Memory`, available as
`machine.memory`. It holds all of the kernel's data, including the page cache and the virtio
queues. The main thread and every worker use this same memory, and they coordinate with atomic
operations on it.

Each user process has a separate `WebAssembly.Memory` of its own, which all of its threads
share. A program cannot address kernel memory as data. When a system call needs to move data
between the two, the kernel copies it.

## Devices

The kernel finds its devices in a device tree that the host builds. The host passes
devices as records that can contribute a virtio transport, kernel arguments
and initramfs archives. A disk contributes a transport. The guest agent
contributes both a vsock transport and an archive.

The virtio queues live in kernel memory. A device reads requests from that memory and writes
its replies there, and then raises an interrupt. Devices run on the main thread, unless you
move one into a worker of your own with `workerDevice()`.

## The guest agent

The guest agent is a small C program that the host gives the kernel as its initramfs, and the
kernel runs it as PID 1. The host opens a session, mounts filesystems through
the agent and calls `guest.enterRoot()` to switch into the mounted system.
The agent stays PID 1 there and reaps orphaned processes.

The agent also adds a vsock device, which carries stream connections between the guest and
your process. Your process opens these connections and the agent accepts them. One
connection lasts as long as the session, and further connections carry requests. A request
asks the agent to make one system call, to start a program, or to wait for a program to exit.
Higher-level operations, such as `guest.fs.readFile()`, are made of these requests on the host
side. That includes a program's pipes and terminal: your process makes them with system calls,
and the agent hands them to `posix_spawn()` as the program starts.

## Power

`guest.shutdown()` and `guest.reboot()` delegate to the guest agent. The host uses its
existing vsock session to send PID 1 a signal. `SIGUSR2` and `SIGUSR1` request power-off,
and `SIGTERM` requests reboot. BusyBox’s `poweroff`, `halt` and `reboot` commands use the
same signals. The agent stops processes, syncs and unmounts filesystems, then calls
`reboot(2)`.

The kernel reports a power-off, panic or reboot to the host. A power-off closes the devices
and resolves `machine.exited`. A reboot ends this machine
with reason `"reboot"`. The host can start another boot using fresh devices.
Aborting the machine's signal or disposing it stops the workers immediately.

## Running a program

When a process calls `execve()` on a WebAssembly file, the kernel's `binfmt_wasm` handler
loads it. The kernel reads the whole file, compiles it as a WebAssembly module in the
process's worker, and gives the process a new memory. It then calls the module's `_start`
function.

A program imports only its memory and a few functions from the kernel, the most important of
which makes system calls. Each executable is a single statically linked `wasm32` module.
The SDK targets `wasm32-unknown-linux-musl` in Clang, `wasm32-lowland-linux-musl` in Rust,
and `GOOS=linux GOARCH=wasm` in Go. C, C++ and Rust share the musl ABI.

## What this means for programs

Programs can start a new process with `posix_spawn()`. They cannot resume a copy of the
current WebAssembly call stack in a child with `fork()`, or map files with `mmap()`.
Signals arrive at system calls. Compiling on exec means large programs start slowly.
[What runs, and what doesn't](what-runs.md) turns each of these into what to change in a program.

[Next · The security model](security-model.md)
