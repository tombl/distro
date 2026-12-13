# lowland

Lowland runs the Linux kernel, ported to WebAssembly, inside a browser tab or a Node.js process.
You can embed it in your own app as a sandbox for Linux programs.

Try it at [low.land](https://low.land). Read the documentation at
[docs.low.land](https://docs.low.land).

## Run a command

Install `lowland` with `npm install lowland`. Save this as `hello.mjs` and run `node hello.mjs`.

```js
import { Linux } from "lowland";

await using linux = await Linux.create();
const result = await linux.run(["uname", "-a"]);
console.log(new TextDecoder().decode(result.stdout));
```

Each machine starts with a fresh writable root. To run your own build, pass
`{ image: "app.erofs" }` to `Linux.create()`. See the [quick start](https://docs.low.land/quick-start/)
for browser setup and the [porting guide](https://docs.low.land/your-own-software/) for the SDK.

The [porting template](templates/port) builds a C program into an image. Run
`npm run boot` in the template to try it in Node and `npm run dev` to open it
in a browser. Both hosts use the same [module](templates/port/hello.mjs).
To distribute the program by itself, run `nix build .#apk` in the template.

## Package

[`lowland`](packages/lowland) is the one npm package. Its entry points are layers you can
use on their own:

| Entry point           | Description                                                  |
| --------------------- | ------------------------------------------------------------ |
| `lowland`             | `Linux`, a machine with the guest agent and an image.        |
| `lowland/machine`     | Boots a Linux machine and attaches devices to it.            |
| `lowland/guest`       | Runs programs and works with files inside a booted machine.  |
| `lowland/image`       | The canonical system image, and `lowland/image/build`.       |
| `lowland/node`        | `NodeFS`, a host directory, and `nodeNetwork()`, the host network. |
| `lowland/browser`     | `BrowserFS`, the origin private file system for the guest.   |

It also provides the `lowland` command line.

## Building from source

See [contributing.md](contributing.md).
