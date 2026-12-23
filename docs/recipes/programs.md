# Programs

These continue from the `guest` in [Get started](start.md).

[Recipes](README.md) · [`Guest`](../reference/guest.md#guest) · [`SpawnOptions`](../reference/guest.md#spawnoptions)

## Run a program and read its output

```js
const result = await guest.run(["ls", "-l", "/"]);
console.log(result.status); // { success: true, code: 0, signal: null }
console.log(new TextDecoder().decode(result.stdout));
```

A failing program does not reject, so check `status.success`. There is no
shell. For pipes and globs, run `["sh", "-c", "ls *.txt | wc -l"]`.

## Give it input, a directory and variables

```js
const sorted = await guest.run(["sort"], {
  input: "pear\napple\n",
  cwd: "/tmp",
  env: { LC_ALL: "C" },
});
```

## Stream a long-running program

```js
const child = await guest.spawn(["tr", "a-z", "A-Z"]);
const output = new Response(child.stdout).text();

const writer = child.stdin.getWriter();
await writer.write(new TextEncoder().encode("shout\n"));
await writer.close();

console.log(await output); // "SHOUT\n"
console.log(await child.status);
```

Start reading before you close the input. A program whose output is full stops
reading, and `close()` waits for it.

## Log to a file in the guest

```js
await using log = await guest.fs.open("/tmp/build.log", {
  write: true,
  create: true,
  truncate: true,
});
await guest.run(["make"], { stdio: ["null", log, "stdout"] });
```

## Stop a program after a second

```js
await guest.run(["sleep", "30"], { signal: AbortSignal.timeout(1000) });
// rejects with a TimeoutError
```

This cannot stop a program in a loop without system calls. See
[the limits](../limits.md#programs).

## Run untrusted code with a deadline

Boot a machine for each job and put the deadline on the machine. That stops
any program, and one job cannot see another's files.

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
  await guest.mount("/dev/disk/by-id/virtio-system", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.enterRoot("/system");
  await guest.mount("tmpfs", "/tmp", { type: "tmpfs", data: "mode=1777" });
  const { stdout, stderr, status } = await guest.run(["sh", "-c", code]);
  const decoder = new TextDecoder();
  return { stdout: decoder.decode(stdout), stderr: decoder.decode(stderr), status };
}

console.log(await runSnippet("echo hello; uname -m"));
```

## Show a shell in xterm.js

Install `@xterm/xterm`. Without its stylesheet the terminal looks broken.

```ts
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

const terminal = new Terminal();
terminal.open(document.querySelector("#terminal")!);

await using shell = await guest.spawn(["sh"], {
  terminal: { rows: terminal.rows, columns: terminal.cols },
  env: { TERM: "xterm-256color" },
});
const input = shell.stdin.getWriter();
const encoder = new TextEncoder();
terminal.onData((data) => void input.write(encoder.encode(data)));
terminal.onResize(({ rows, cols }) => void shell.resize({ rows, columns: cols }));
void shell.stdout.pipeTo(
  new WritableStream({
    // Wait until it is drawn, so fast output does not pile up in memory.
    write: (data) => new Promise<void>((resolve) => terminal.write(data, resolve)),
  }),
);

await shell.status;
```

A job left in the background can keep `stdout` open after the shell exits, so
wait for `status`. The terminal closes when `await using` goes out of scope.

## Wait for a server to start

`spawn()` resolves when the program starts, not when it is listening. Retry
the first connection briefly. [Networking](networking.md#fetch-from-a-server-in-the-guest)
shows how to connect.
