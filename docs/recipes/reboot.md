# Handle a guest reboot

Each `bootMachine` call runs one kernel. A reboot ends that run with
`{ reason: "reboot" }` after the devices close. Choose what happens next
where you choose the boot medium and initialize the guest.

## Restart a persistent VM

Keep the writable disk bytes outside the loop. Here `diskBytes` is a
`Uint8Array` containing the disk image, and `initramfs` mounts that disk.

```js
import { blockDevice, memoryStorage } from "lowland/devices"
import { bootMachine } from "lowland/machine"

for (;;) {
  const storage = memoryStorage(diskBytes, { writable: true })
  await using machine = await bootMachine({
    cpus: 2,
    initramfs: [initramfs],
    devices: [blockDevice(storage, { serial: "root" })],
  })

  const exit = await machine.exited
  if (exit.reason === "crash") throw exit.error
  if (exit.reason !== "reboot") break
}
```

Create fresh devices each time. If you use the guest agent, create it and
call `agent.init(machine)` inside the loop too. A guest session ends with its kernel.

## Rerun a browser bootloader

When the page selects the boot disk, an installer can change what the next
page load should boot. In a page dedicated to one VM, reload on reboot.

```js
const exit = await machine.exited
if (exit.reason === "reboot") location.reload()
```

## Fail a one-shot job

If a test or build expects the guest to power off, treat a reboot as an
unexpected exit. This keeps a broken boot from looping indefinitely.

```js
const exit = await machine.exited
if (exit.reason === "crash") throw exit.error
if (exit.reason !== "poweroff") throw new Error(`Unexpected exit: ${exit.reason}`)
```
