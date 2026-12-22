# Running programs

[Library](README.md) · [Manual](../README.md)

A machine is one Linux kernel with its own memory and workers. This chapter covers how a machine
starts and ends, how your JavaScript runs programs in it, and starts the example service: a
function that takes a shell snippet from a user, runs it, and returns its output.

## The machine

Use the [quick start](README.md) to create `machine` and `guest`.
Choose `cpus` explicitly. Each virtual CPU lets one guest task run at a time.
The kernel schedules tasks across CPUs, so one CPU can still run many threads.

## How a machine ends

`machine.exited` resolves once. Its `reason` is one of four values.

- `poweroff` means Linux powered down. Use `await guest.shutdown()` to ask
  PID 1 to stop processes, sync storage and unmount filesystems.
- `reboot` means Linux requested another boot. Create a new machine and
  fresh devices, reopening the same backing storage to retain disk state.
- `kill` means the host stopped execution immediately. Disposing a machine,
  aborting its signal or reaching a shutdown timeout can all cause this.
- `crash` carries an `error` from the kernel or a device.

`await using` disposes the machine when the scope ends. If you have a
writable disk, call `await guest.shutdown()` first to
[flush writes](files-and-storage.md#dont-lose-writes).

## Run a program

`guest.run()` starts a program, waits for it to exit, and returns its exit status and
everything it wrote:

```js
const result = await guest.run(["ls", "-l", "/"]);
result.status; // { success: true, code: 0, signal: null }
result.stdout; // Uint8Array
```

The argv array goes to `execve()` as it is. There is no shell, so nothing is split, quoted or
expanded, and the first element is looked up on `PATH`. Programs start in `/`, as root, with
`PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, `HOME=/root` and
`TMPDIR=/tmp`. Set `cwd` to change the working directory. Variables in `env` add to or replace
these defaults, so setting `env.PATH` replaces the whole search path.

`input` is what the program reads on its standard input, as text or bytes. Without it, the
program's input is empty:

```js
const sorted = await guest.run(["sort"], { input: "pear\napple\n" });
```

A nonzero exit does not reject. Check `status.success`. A program killed by a signal has a
`code` of `null`, and `signal` holds the signal's name, such as `"SIGKILL"`, or its number if
it has no name in the `Signal` type. `exitCode(status)` from `lowland` turns either into the
number a shell would report, such as 137 for `SIGKILL`.

`run()` rejects when the program could not start, for example with a `SystemError` whose `code`
is `"ENOENT"`. It also rejects when its `signal` aborts, when the connection to the guest is
lost, and when an `input` stream errors, after the program has been given the end of its input.
An `input` that cannot be read at all, such as a locked stream, is a `TypeError` before the
program starts.

Use `run()` when the output is bounded. It keeps all of it in memory. For anything long-running
or chatty, use `spawn()`.

## Stream with spawn

`guest.spawn()` resolves once the program has started, with a process whose standard streams
are web streams:

```js
const process = await guest.spawn(["tr", "a-z", "A-Z"]);

const output = new Response(process.stdout).text();

const writer = process.stdin.getWriter();
await writer.write(new TextEncoder().encode("shout\n"));
await writer.close();

console.log(await output); // "SHOUT\n"
console.log(await process.status);
```

`write()` resolves once the bytes are queued on the host, but `close()` waits until the guest
has read all of them. Start reading the output before you close standard input. Otherwise a
program that fills its output pipe stops reading its input, and `close()` never resolves.

Up to eight programs started by `run()` and `spawn()` can be running at a time. Further calls
wait for a slot. If the call's `signal` aborts while it waits, the call rejects with the abort
reason immediately and the program never starts.

## Redirect standard streams

The `stdio` option connects a program's standard input, output, and error to something other
than a pipe, as a shell's redirections would. Each entry is `"pipe"`, the default. It can also be
`"null"` for `/dev/null`, or `"stdout"`, for standard error only, like `2>&1`. Or it can be a
guest file opened with `guest.fs.open()`, which the program reads or writes directly without the
data passing through your process:

```js
await using log = await guest.fs.open("/tmp/build.log", {
  write: true,
  create: true,
  truncate: true,
});
const result = await guest.run(["make"], { stdio: ["null", log, "stdout"] });
```

The program shares the file's offset with you, and keeps its own reference to the file, so
closing the `FsFile` afterwards is fine. A stream that is not a pipe has nothing behind it.
`stdout` and `stderr` are empty, and writes to `stdin` reject. Closing such a `stdin` does
nothing: the file stays open, and the program's input is unchanged.

## Time limits, and what they cannot stop

Pass an `AbortSignal` to give a program a deadline. If the signal aborts while the program is
running, Lowland kills the program. The promise returned by `run()`, or the process's `status`
if you used `spawn()`, rejects with the abort reason.

```js
await guest.run(["sleep", "30"], { signal: AbortSignal.timeout(1000) });
// rejects with a TimeoutError
```

`process.kill()` sends `SIGTERM` or a signal you name. Once the guest has reaped the process, it
does nothing, because the process ID may already belong to another program.

Here Lowland differs from Linux on real hardware. The kernel cannot interrupt WebAssembly while
it runs, so a program receives signals only when it makes a system call. A program stuck in a
loop that makes no system calls ignores every signal, `SIGKILL` included, and keeps its CPU.
With `cpus: 1`, nothing else in the machine runs until it makes one. The pending call does not
reject either, because it waits for the program to be reaped first. `shutdown()` cannot stop
such a program either, and ends in its timeout.

For a deadline on the entire machine, give `bootMachine` an abort signal.

## The example: run a snippet

The example service gets a fresh machine for each snippet and enforces its deadline by killing
that machine. Fresh machines mean one user's snippet cannot see another's files, and a machine
is the boundary the [security model](security-model.md) relies on.

```js
import { blockDevice, bootMachine, guestAgent, MountFlags } from "lowland";
import { rootImage } from "lowland/image";

export async function runSnippet(code, { timeout = 5000 } = {}) {
  const agent = guestAgent();
  const disk = blockDevice(await rootImage(), { serial: "system" });
  await using machine = await bootMachine({
    cpus: 1,
    devices: [agent, disk],
    signal: AbortSignal.timeout(timeout),
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-system", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.enterRoot("/system");
  await guest.mount("tmpfs", "/tmp", { type: "tmpfs", data: "mode=1777" });
  const { stdout, stderr, status } = await guest.run(["sh", "-c", code]);
  const decoder = new TextDecoder();
  return { stdout: decoder.decode(stdout), stderr: decoder.decode(stderr), status };
}

console.log(await runSnippet("echo hello; uname -m"));
```

Each invocation has a private writable `/tmp`. Aborting the machine can reject
a pending guest operation. The host can check `machine.exited` for the reason.

## Terminals

The guest agent does not need a terminal, but people like one. The `terminal` option runs a
program on a pseudoterminal in the guest instead of on pipes. The program leads its own session
with that terminal as its controlling terminal, so a shell gets job control, and the guest's line
discipline handles echo, line editing, Ctrl+C and Ctrl+Z. Your page only moves bytes. Standard
error arrives in `stdout`, as on any terminal.

With [xterm.js](https://xtermjs.org/), starting a new shell whenever the last one exits:

```ts
import { Terminal } from "@xterm/xterm";

const terminal = new Terminal();
terminal.open(document.querySelector("#terminal")!);
const encoder = new TextEncoder();

for (;;) {
  const shell = await guest.spawn(["sh"], {
    terminal: { rows: terminal.rows, columns: terminal.cols },
    env: { TERM: "xterm-256color" },
  });
  const input = shell.stdin.getWriter();
  const typing = terminal.onData((data) => void input.write(encoder.encode(data)));
  const resizing = terminal.onResize(({ rows, cols }) => {
    void shell.resize({ rows, columns: cols });
  });
  const output = shell.stdout.pipeTo(
    new WritableStream({
      write: (data) => new Promise<void>((resolve) => terminal.write(data, resolve)),
    }),
  );
  await shell.status;
  typing.dispose();
  resizing.dispose();
  await Promise.race([output, new Promise((resolve) => setTimeout(resolve, 1000))]);
  await shell[Symbol.asyncDispose]();
}
```

Resolving each write only after xterm.js has drawn it applies backpressure. A guest that prints
faster than the page can draw slows down, so output does not pile up in memory. `resize()` sends
`SIGWINCH` to the foreground program.

`stdout` only ends once every program has closed the terminal, and a job the shell left in the
background can keep it open. That is why the loop waits for `status`, then gives the output a
second to finish. Disposing of the process hangs up the terminal, which
ends `stdout` and discards anything the guest has not yet delivered. It also kills the process, if
it is still running.

`run()` takes `terminal` too, and hangs up the terminal once the program has exited and its
output has been read. A background job that the program left behind loses its terminal then.

`consoleDevice(input, output)` from `lowland/devices` is the other way to get a terminal. Pass it
in `devices`. It adds a console that the guest sees as `/dev/hvc0`, which shows kernel messages
and suits an `init` that starts a shell on it.

To see early kernel messages, pass a writable byte stream as `bootConsole`
to `bootMachine`. This also works when the guest agent fails to start.

[Next · Files and storage](files-and-storage.md)
