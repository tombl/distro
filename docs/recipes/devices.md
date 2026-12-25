# Devices

A device in JavaScript works in Node.js and in browsers, and needs nothing
special in the guest.

## Share files that aren't on a disk

`fileSystemDevice()` takes any object with the methods of `FS`. This one has a
single file, which it makes up when a program reads it.

```js
import { fileSystemDevice } from "lowland/machine";

const top = { mode: 0o040755, size: 0n };
const clock = { mode: 0o100444, size: 25n };

const files = {
  root: top,
  lookup: (_parent, name) => (name === "now" ? clock : undefined),
  getattr: (node) => node,
  open: () => new TextEncoder().encode(`${new Date().toISOString()}\n`),
  read: (_node, bytes, offset, length) =>
    bytes.subarray(Number(offset), Number(offset) + length),
  opendir: () => null,
  readdir: () => [{ name: "now", node: clock }],
};

const device = fileSystemDevice(files, { tag: "clock" });
// Boot with `device`, then:
await guest.fs.mkdir("/tmp/clock");
await guest.mount("clock", "/tmp/clock", { type: "virtiofs" });
console.log(await guest.fs.readTextFile("/tmp/clock/now"));
```

A node, such as `clock`, stands for a file. Return the same object each time for
the same file. What `open()` returns stands for the open file, and comes back as
the second argument of `read()`.

To refuse something, throw an `FSError`. Its code is what the program sees.

## Write a virtio device

`virtioDevice()` takes a function that returns the device's ID, how many queues
it has, and a `kick()` that handles them. The guest's kernel needs a driver for
the ID. Lowland's has them for 1 (net), 2 (block), 3 (console), 4 (entropy), 19
(vsock) and 26 (filesystem). This device is a source of randomness that isn't
random, for tests that must repeat:

```js
import { virtioDevice } from "lowland/machine";

const fixed = virtioDevice(() => ({
  id: 4,
  queues: 1,
  kick(_index, queue) {
    for (const chain of queue) {
      let written = 0;
      for (const { array } of chain) {
        array.fill(4);
        written += array.length;
      }
      chain.release(written);
    }
  },
}));
// Boot with `fixed`, then:
const result = await guest.run(["head", "-c", "4", "/dev/hwrng"]);
console.log(result.stdout); // Uint8Array(4) [ 4, 4, 4, 4 ]
```

A buffer's `array` is the guest's own memory:

- Copy bytes that you want to keep. The guest reuses them once you release the
  chain.
- Copy bytes before you check them. The guest can change them at any time.
- Some web APIs refuse shared memory, such as Web Crypto. Give them a copy.

`kick()` can be async. Calls for one queue never overlap, so one that waits for
the next never ends. To work on several requests at once, pass each promise to
the context's `waitUntil()`.

When Linux takes a queue back, it waits until your kicks end. `kick()` gets an
`AbortSignal` as its third argument for that. When it aborts, stop waiting for
anything that may never happen, such as data from a network.

For a queue of empty buffers that the guest posts ahead, as a network card's
does, use an `RxQueue`.
