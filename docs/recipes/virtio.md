# Write a virtio device

Give `virtioDevice` the device ID and queue count expected by the Linux
driver. This example implements a single virtio entropy queue. For ordinary
use, Lowland includes `entropyDevice()`.

```js
import { virtioDevice } from "lowland/machine"

const rng = virtioDevice({
  id: 4,
  queues: 1,

  kick(index, queue) {
    for (const chain of queue) {
      let written = 0
      for (const { array, writable } of chain) {
        if (!writable) throw new Error("Expected an entropy buffer")
        for (let i = 0; i < array.length; i += 65536) {
          crypto.getRandomValues(array.subarray(i, i + 65536))
        }
        written += array.length
      }
      chain.release(written)
    }
  },
})
```

Include `rng` in the machine's `devices` array. The transport copies the
buffers and publishes the reported bytes when you release a chain. A kick
can await host I/O. Waiting for another kick on the same queue would deadlock.

For stateful hardware, use `reset()` to forget guest buffers when Linux
resets the driver, including during probing. Use `close()` to release the
backend once outstanding work finishes.
