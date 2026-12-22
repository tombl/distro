# Start a guest session

Attach the agent once. It supplies an initramfs containing PID 1 and a vsock
device. The machine starts the kernel, then the agent waits for its session
port and mounts proc, sysfs and devpts. PID 1 already mounted devtmpfs.

This boots the packaged system read-only and gives programs a writable
temporary directory.

```js
import { blockDevice } from "lowland/devices"
import { bootMachine } from "lowland/machine"
import { guestAgent, MountFlags } from "lowland/guest"
import { rootImage } from "lowland/image"

const agent = guestAgent()
const root = blockDevice(await rootImage(), { serial: "system" })
await using machine = await bootMachine({ cpus: 1, devices: [agent, root] })
const guest = await agent.init(machine)
try {
  await guest.fs.mkdir("/system")
  await guest.mount("/dev/vda", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  })
  await guest.enterRoot("/system")
  await guest.mount("tmpfs", "/tmp", { type: "tmpfs", data: "mode=1777" })
  const result = await guest.run(["uname", "-a"])
  console.log(new TextDecoder().decode(result.stdout))
} finally {
  const exit = await guest.shutdown()
  if (exit.reason === "crash") throw exit.error
}
```

With one disk its guest path is `/dev/vda`. For several disks, look up the
serial in sysfs. Spaces count. A matching serial must identify exactly one disk.

```js
async function diskPath(guest, serial) {
  const matches = []
  for await (const { name } of guest.fs.readDir("/sys/block")) {
    if (!name.startsWith("vd")) continue
    const id = await guest.fs.readTextFile(`/sys/block/${name}/serial`)
    if (id === serial) matches.push(`/dev/${name}`)
  }
  if (matches.length !== 1) throw new Error(`Found ${matches.length} disks named ${serial}`)
  return matches[0]
}
```

For a shared directory, attach `fileSystemDevice(fs, { tag: "work" })` at boot.
After entering the root, create the mount point on a writable filesystem and
call `await guest.mount("work", "/tmp/work", { type: "virtiofs" })`.

## Choose when to change root

You can stay in the initramfs to inspect or prepare disks. It contains the
agent alone, so a shell needs a system image. To change root, mount a system
with `dev`, `sys` and `proc` directories. Call `enterRoot` before starting
commands or opening files. It moves the three system mounts, calls
`pivot_root`, detaches the old root and sets the working directory to `/`.
Existing descriptors can still refer to the old tree. See
[Use a writable overlay](overlay.md) to keep the original image unchanged.

PID 1 remains the agent. To run another program, use `guest.spawn(argv)`
and decide what its exit means in your application. Wait for the program's
own readiness signal before serving requests.

## Share the transport and reconnect

Pass an existing `vsockDevice()` to `guestAgent(vsock)`, or use
`agent.vsock`. Other ports remain available to the application. The agent
uses guest ports 1024 and 1025. Include only the agent in the device list
for this transport because Linux supports one vsock device.

Use `agent.init(machine)` once on a fresh boot. For complete control over
initial mounts, use `agent.connect(machine)` directly. Keep proc mounted at
`/proc` for descriptor paths and graceful shutdown.

```js
guest.disconnect()
const next = await agent.connect(machine)
console.log(await next.fs.readTextFile("/proc/version"))
await next.shutdown()
```

Disconnecting ends the session's commands and closes its descriptors.
The machine and mounts survive. A new session gets fresh handles.
A reboot ends the machine. See [Handle a guest reboot](reboot.md).

Machine disposal cuts power. For persistent storage, ask PID 1 to shut down
and check for a `poweroff` exit. A `kill` exit can mean the deadline expired
before the filesystems were clean. If you supply your own initramfs and omit
the agent, use your own readiness and shutdown protocol.
