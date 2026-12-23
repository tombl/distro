# Write a virtio device

[Recipes](README.md) · [`virtioDevice()`](../reference/machine.md#virtiodevice)

Give `virtioDevice` a function that returns the device ID and queue count the
Linux driver expects, and a `kick` that handles its queues. Every device in
`lowland/devices` is built this way. This example is a virtio entropy device,
which is what `entropyDevice()` gives you.

```js
import { virtioDevice } from "lowland/machine"

const rng = virtioDevice(() => {
  // Web Crypto refuses shared memory, so fill a buffer of our own.
  const random = new Uint8Array(65536)
  return {
    id: 4,
    queues: 1,
    kick(index, queue) {
      for (const chain of queue) {
        let written = 0
        for (const { array, writable } of chain) {
          if (!writable) throw new Error("Expected an entropy buffer")
          for (let i = 0; i < array.length; i += random.length) {
            const bytes = random.subarray(0, array.length - i)
            array.set(crypto.getRandomValues(bytes), i)
          }
          written += array.length
        }
        chain.release(written)
      }
    },
  }
})
```

Include `rng` in the machine's `devices` array.

## Buffers

A buffer's `array` is the guest's own memory. Read and write it in place, and
release the chain with the number of bytes you wrote.

- Copy bytes you want to keep. The guest reuses the memory once you release
  the chain.
- Copy bytes before you check them. The guest can change them at any time.
- Some web APIs refuse shared memory, such as Web Crypto and
  `CompressionStream`. Give them a copy.

## Waiting

A kick can await host I/O. Kicks on one queue never overlap, so waiting for
another kick on the same queue would deadlock.

Linux resets a device while probing it and before reusing its memory. The
guest then waits until your kicks settle. `kick` receives an `AbortSignal` as
its third argument, which aborts when the guest takes the queue back or the
device closes. Stop waiting then for anything that may never happen, such as
a reader taking your output.

To handle requests alongside each other, start each one and pass its promise
to `waitUntil`, so that a reset waits for it too:

```js
virtioDevice(({ waitUntil }) => ({
  id: 2,
  queues: 1,
  kick(index, queue) {
    for (const chain of queue) waitUntil(handle(chain))
  },
}))
```

## Receiving

For a queue of buffers that the guest posts ahead of the data, such as a
network card's, use an `RxQueue`. Post each kick to it, wait for `ready()`,
and fill one chain at a time with `deliver()`.

```js
import { RxQueue, virtioDevice } from "lowland/machine"

const rx = new RxQueue()
const device = virtioDevice(({ signal }) => {
  signal.addEventListener("abort", () => rx.close())
  return { id, queues: 1, kick: (index, queue, taken) => rx.post(queue, taken) }
})
```

## State

- `config` is the device's configuration space. Change its bytes, then call
  the context's `updateConfig()` to tell the guest.
- `reset()` runs after a driver reset. Forget what the guest told you.
- The context's `signal` aborts when the device starts closing. `close()`
  runs once outstanding work finishes, to release the backend.
