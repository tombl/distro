# The layers beneath

[Library](README.md) · [Manual](../README.md)

The machine boots a kernel. The guest agent supplies an initramfs and a
vsock device. An application chooses the disks, the mount sequence and when
it considers the system ready. The root import re-exports them all. Use
`lowland/machine` and `lowland/devices` for a boot without the agent.

## Devices

Each device describes what it contributes at boot. It can provide a virtio
transport, kernel arguments, initramfs archives or a combination. The machine
takes ownership of the devices when you call `bootMachine`, including on
failed startup. Construct new devices for the next boot.

```js
import { bootMachine, entropyDevice, guestAgent } from "lowland";

const agent = guestAgent();
await using machine = await bootMachine({
  cpus: 2,
  devices: [agent, entropyDevice()],
  bootConsole: new WritableStream({
    write(bytes) { console.log(new TextDecoder().decode(bytes)); },
  }),
});
const guest = await agent.init(machine);
console.log(await guest.fs.readTextFile("/proc/version"));
```

That machine has no disk or shell. The agent runs from the initramfs.
Attach a disk before boot to use [your own root](files-and-storage.md).
For a custom virtio device, implement the driver interface and use
`virtioDevice`. To run a device in a worker, connect `workerDevice` and
`serveDevice` over a message port.

## A boot of your own

`bootMachine` resolves once the kernel starts executing. `agent.init(machine)`
opens a session and mounts proc, sysfs and devpts. After mounting your root
filesystem, call `guest.enterRoot(path)` to move those system mounts with
`/dev` into the new tree. Run a program with `guest.spawn` and wait for
an application-specific signal, such as a successful connection to its port.

A machine has at most one vsock device. Share the agent's transport through
`agent.vsock`, leaving ports 1024 and 1025 to the agent. To end a session,
call `guest.disconnect()`. This ends its commands and closes its file
descriptors. The running machine retains its mounts. Use
`await agent.connect(machine)` to open the next session.

## Machines without the guest agent

You can boot a kernel with your own init. This example builds a read-only root with
BusyBox. The kernel runs `/sbin/init`, which prints the kernel version to the console
and powers off. As PID 1, the script calls `poweroff -f` directly. A system with
other processes and writable disks should stop its services and unmount those disks first.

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

In Node, attach the image as the first block device, `/dev/vda`, and pass the console
output to the terminal.

```js
import { blockDevice, consoleDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { fileStorage } from "lowland/node";

const input = new ReadableStream({ start(controller) { controller.close(); } });
const output = new WritableStream({ write(chunk) { process.stdout.write(chunk); } });

await using machine = await bootMachine({
  cpus: 1,
  args: ["root=/dev/vda", "ro"],
  devices: [
    blockDevice(await fileStorage("app.erofs")),
    consoleDevice(input, output),
  ],
});
console.log(await machine.exited); // { reason: "poweroff" }
```

Disposing the machine stops it immediately. If you need to request a clean
shutdown from the host, attach the guest agent or teach your init to accept requests
over a channel such as [vsock](../reference/machine.md).

[Next · Hosting](hosting.md)
