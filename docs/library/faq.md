# Questions

[Library](README.md) · [Manual](../README.md)

## Is it an emulator?

No. The Linux kernel is compiled to WebAssembly, as it would be compiled for any other
architecture, and guest programs are compiled to WebAssembly too. Your JavaScript engine runs
both as native code. Nothing interprets x86 or RISC-V instructions.

## Can I run my existing binaries, or a Docker image?

No. Programs have to be compiled for 32-bit WebAssembly Linux. The public repository has a few
dozen ported packages, and the SDK builds C, C++, Rust and Go programs. See
[Your own software](your-own-software.md).

## Is it safe to run untrusted code?

Inside one machine, assume no. Treat any WebAssembly a guest runs as able to run arbitrary
machine code in its thread, and that thread can reach the whole kernel's memory. Users,
namespaces and cgroups inside a machine are not a boundary. Give each tenant its own machine.
[The security model](security-model.md) explains why.

## Does it work in Node.js?

Yes, Node.js 24.20 or a later 24 release, or 26.7 or later, and it can do more there: real TCP
and host directories.

## Which browsers?

Current Chrome, Firefox and Safari, on pages served with the cross-origin isolation headers in
[Hosting](hosting.md#the-headers).
Safari does not support `await using` yet, so code that runs there calls
`await machine[Symbol.asyncDispose]()` in a `finally` block.

## Can guests reach the internet?

Only if you attach a network and write the function that opens connections. In Node.js that can
be real TCP. In a browser it is HTTP through `fetch()`, with the page's cross-origin rules. See
[Networking](networking.md).

## Can I run Python, or a shell, or Git?

Yes. Python, Lua, QuickJS, Git, curl, SQLite, Vim and BusyBox are in the public repository.

## Can I boot an image that uses systemd?

No. The guest agent is PID 1, as `tini` is in a container, and runs your `init` as its child.
Images that need systemd or OpenRC as PID 1 are not supported. See
[What runs, and what doesn't](what-runs.md#running-as-pid-1).

## Can it run Node.js inside the guest?

No. Node.js has not been ported.

## Does data survive a reload?

Not by default. The root filesystem's changes live in memory. Mount a disk backed by OPFS or a
host file to keep data. See [Files and storage](files-and-storage.md#keeping-data-between-runs).

## How many machines can I run?

As many as memory allows. Each machine has its own kernel memory and workers, and nothing is
shared between them except read-only images.

## Can I write my own virtual devices?

Yes, if the kernel has a driver for it. `virtioDevice()` from `lowland/machine` is what the
devices in `lowland/devices` are built on. See [Write a virtio device](../recipes/virtio.md). Often
you only need to supply the backend of an existing one: storage for a block device, streams for a
console, or an `FS` for a shared directory.
