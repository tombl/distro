# Machines

[Recipes](README.md) · [`bootMachine()`](../reference/machine.md#bootmachine) · [`Guest`](../reference/guest.md#guest)

## Shut down cleanly

```js
const exit = await guest.shutdown();
if (exit.reason === "crash") throw exit.error;
if (exit.reason === "kill") console.warn("Linux did not stop in time");
```

This stops programs, writes everything to disk and unmounts. Disposing of the
machine cuts the power instead.

## Restart when Linux reboots

Each `bootMachine()` runs one kernel, so boot again with new devices. Here
`boot()` is your own function that opens the disk and calls `bootMachine()`.

```js
for (;;) {
  await using machine = await boot();
  const exit = await machine.exited;
  if (exit.reason === "crash") throw exit.error;
  if (exit.reason !== "reboot") break;
}
```

In a page that runs one machine, `location.reload()` does the same.

## See why a boot fails

```js
const machine = await bootMachine({
  cpus: 1,
  devices,
  bootConsole: new WritableStream({
    write: (bytes) => console.log(new TextDecoder().decode(bytes)),
  }),
});
```

If the root disk does not mount, check that the `type` you pass to `mount()`
matches the disk and that a downloaded image is not an HTML error page. An ext4
disk that was not unmounted needs `writable: true` once, to recover.

## Boot without the guest agent

Linux runs your own `/sbin/init`, and there is no `guest`.

`init.sh`

```sh
#!/bin/sh
export PATH=/sbin:/bin:/usr/sbin:/usr/bin
mount -t devtmpfs devtmpfs /dev
exec >/dev/console 2>&1
uname -sr
exec poweroff -f
```

```sh
npx lowland image -p busybox -f ./init.sh:/sbin/init:0755 -o app.erofs
```

```js
import { blockDevice, consoleDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { fileStorage } from "lowland/node";

const input = new ReadableStream({ start: (controller) => controller.close() });
const output = new WritableStream({ write: (chunk) => void process.stdout.write(chunk) });

await using machine = await bootMachine({
  cpus: 1,
  args: ["root=/dev/vda", "ro"],
  devices: [blockDevice(await fileStorage("app.erofs")), consoleDevice(input, output)],
});
console.log(await machine.exited); // { reason: "poweroff" }
```

## Talk to the guest over vsock

`agent.vsock` is the agent's own connection to the machine. Ports other than
1024 and 1025 are yours. A machine can have only one vsock device. See
[`VsockDevice`](../reference/devices.md#vsockdevice).
