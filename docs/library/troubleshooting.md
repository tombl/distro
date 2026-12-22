# Troubleshooting

[Library](README.md) · [Manual](../README.md)

## `bootMachine()` fails in the browser with an error about `SharedArrayBuffer` or shared memory

The page is not cross-origin isolated. Evaluate `crossOriginIsolated` in its console. If it is
`false`, the document was served without the headers in
[Hosting](hosting.md#the-headers). Check them in the network panel, on the document itself, not
on its scripts.

## `SecurityError` when the machine boots

The kernel tried to start a worker from another origin. This happens when an import map points
the packages at a CDN. Serve them from the page's origin.

## The root disk fails to mount

Check the response status, size and content type of downloaded images.
Some development servers answer missing files with HTML. Check that the
filesystem type in `guest.mount()` matches the disk. An ext4 filesystem
with an outstanding journal needs write access for recovery.

## The guest starts with BusyBox but my program is missing

Attach your own disk in place of `blockDevice(await rootImage())`.
Check the executable after `guest.enterRoot()` with
`await guest.fs.stat("/usr/local/bin/hello")`.

## The machine fails during boot and nothing explains why

Pass `bootConsole: output` to `bootMachine()` to see the kernel's boot
messages. A kernel panic resolves `machine.exited` to `{ reason: "crash", error }`, with a
`MachinePanicError` as the error.

## The Node.js script never exits

A running machine keeps the event loop alive. Call `guest.shutdown()`, or declare it with
`await using`.

## `shutdown()` resolves to `{ reason: "kill" }`

The guest did not power off before the timeout, so the machine was killed, and writes it had not
flushed are lost. A program stuck in a loop without system calls cannot be stopped, and holds
up the shutdown. A stalled storage backend can also delay a flush. Check whether
`await guest.fs.sync()` completes before shutdown.

## A timeout fired, but the program is still running

The program is in a loop that makes no system calls, so it cannot receive signals, `SIGKILL`
included. Kill the machine. See
[What runs, and what doesn't](what-runs.md#busy-loops-and-spinners).

## Everything in the machine stopped

Usually the same cause: with one virtual CPU, a task in a loop without system calls keeps the
CPU, and nothing else in the machine runs. A spin-wait in a program waiting for another thread
does the same. Give the machine more CPUs, or fix the loop to yield.

## `fork` or `mmap` is undeclared when compiling

They do not exist in the guest. See [What runs, and what doesn't](what-runs.md).

## A program installed to `/usr/local/bin` is "not found"

Try the full path, for example `guest.run(["/usr/local/bin/hello"])`. If that works, check
whether you set `env.PATH`. It replaces the [default search path](running-programs.md#run-a-program),
which includes `/usr/local/bin`. If the full path also fails, check the path in the image and,
for a script, the interpreter named on its first line.

## `lowland run` says `cannot execute (ENOEXEC)`

Linux found the file but could not load it as a program. For a script, check the
`#!` line. For WebAssembly, check that you built for Linux with the
[SDK](your-own-software.md). A valid Wasm module can still import functions the
guest cannot supply. For example, a WASI binary expects a WASI runtime.

The CLI exits with status 126. In JavaScript, `guest.spawn()` and `guest.run()`
reject with a `SystemError` whose `code` is `"ENOEXEC"`.

## `wget https://...` fails in the browser

`httpToFetch()` reads plain HTTP requests to find their destination, and TLS from the guest
hides them. Use `http://` URLs in the guest. The browser's `fetch()` adds TLS on the way out.

## Requests from the guest fail in the browser, but work in Node.js

The browser's cross-origin rules apply to the `fetch()` each request turns into. The site does
not send CORS headers. Route the request through a proxy you run, in the `fetch` function you
pass to `httpToFetch()`.

## Connecting to a guest server is refused right after starting it

`spawn()` resolves once the program has started, not once it is listening. Retry the connection
briefly.

## Spawning many programs fails with `ENOMEM` in Safari

Safari frees the memory of a finished process about a second after it exits. A guest that starts
many short-lived programs in quick succession can run out of address space before then. Start
fewer processes, or slow the rate.

## Files written to a disk are missing after reload

The guest kernel can still have buffered writes when a machine is killed or a tab closes.
Call `await guest.fs.sync()` after writes that matter and use `await guest.shutdown()` for
an orderly shutdown. See
[Files and storage](files-and-storage.md#dont-lose-writes).

## `NoModificationAllowedError` when attaching an OPFS disk

Another tab has the same file open. Only one sync access handle can be open at a time. See
[Files and storage](files-and-storage.md#one-tab-at-a-time).

## The Vite dev server fails to boot the machine, but the build works

Vite 7 pre-bundles dependencies and breaks their asset URLs. Exclude the packages in
`optimizeDeps.exclude`, as in [Hosting](hosting.md#bundlers), or use Vite 8.
