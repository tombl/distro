# Library recipes

[Manual](../README.md) · [Library](README.md) · [API reference](../reference/README.md)

- [Start a guest session](../recipes/guest.md)
- [Mount a writable overlay](../recipes/overlay.md)
- [Choose a storage backend](../recipes/storage.md)
- [Keep a browser disk in OPFS](../recipes/opfs.md)
- [Connect machines and serve HTTP](../recipes/networking.md)
- [Handle a reboot](../recipes/reboot.md)
- [Write a virtio device](../recipes/virtio.md)
- [Build an image](images.md)

The examples below run in the [guest session](../recipes/guest.md) before shutdown.

## Run and read the output

```js
const result = await guest.run(["ls", "-l", "/"]);
result.status; // { success: true, code: 0, signal: null }
console.log(new TextDecoder().decode(result.stdout));
```

Pass stdin with `input`, and a deadline with `signal`:

```js
const sorted = await guest.run(["sort"], { input: "pear\napple\n" });
await guest.run(["sleep", "30"], { signal: AbortSignal.timeout(1000) });
```

See [`RunOptions`](../reference/guest.md#runoptions).

## Stream a process

```js
const child = await guest.spawn(["tr", "a-z", "A-Z"]);
const output = new Response(child.stdout).text();

const writer = child.stdin.getWriter();
await writer.write(new TextEncoder().encode("shout\n"));
await writer.close();

console.log(await output); // "SHOUT\n"
console.log(await child.status);
```

See [`ChildProcess`](../reference/guest.md#childprocess).

