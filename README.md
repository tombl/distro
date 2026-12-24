# lowland

Lowland runs the Linux kernel, ported to WebAssembly, inside a browser tab or a Node.js process.
You can embed it in your own app as a sandbox for Linux programs.

Try it at [low.land](https://low.land). Read the documentation at
[the manual](docs/README.md).

## Run a command

You need Node.js 24.20 or later on 24.x, or 26.7 or later.

```sh
npx lowland run uname -a
```

To do the same from JavaScript, in Node.js or a web page, see
[Get started](docs/recipes/start.md).

The [porting template](templates/port) builds a C program into an image. Run
`npm run boot` in the template to try it in Node and `npm run dev` to open it
in a browser. Both hosts use the same [module](templates/port/hello.mjs).
To distribute the program by itself, run `nix build .#apk` in the template.

## Package

[`lowland`](packages/lowland) is the one npm package. It holds the command line
and the [entry points](packages/lowland/README.md#entry-points) you import.

## Building from source

See [contributing.md](contributing.md).
