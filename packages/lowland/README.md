# `lowland`

`lowland` runs Linux machines from JavaScript in Node and browsers, and
builds system images from the command line.

## JavaScript

`Linux` boots a machine and runs commands in it, in Node and in browsers:

```js
import { Linux } from "lowland";
import { NodeFS } from "@lowland/guest/node";

await using linux = await Linux.create({
  mounts: [{ source: new NodeFS("./src"), path: "/work" }],
});
const result = await linux.run(["ls", "/work"]);
console.log(new TextDecoder().decode(result.stdout));
```

`Linux.create()` takes objects rather than paths, so the same code runs in a
browser:

- `image` and each disk's `source` take any source `rootImage()` from
  `@lowland/image` accepts: a file path in Node, a URL, a file handle, bytes,
  a blob, or a response.
- `mounts` take a filesystem: a `NodeFS` for a host directory, or a
  `BrowserFS` from `@lowland/guest/browser` for the origin private file system.
- `network` takes a network from `createNetwork()` in `@lowland/guest`.
- `cpus` and further `plugins` go to the machine.

`run()` collects a command's output, and `spawn()` streams it. Both run
commands in `/` unless their `cwd` option says otherwise.

With the `terminal` option, a command runs on a guest terminal. In a page,
connect it to a terminal emulator such as xterm.js:

```js
const shell = await linux.spawn(["sh"], {
  terminal: { rows: term.rows, columns: term.cols },
});
void shell.stdout.pipeTo(new WritableStream({ write: (bytes) => term.write(bytes) }));
const keys = shell.stdin.getWriter();
term.onData((data) => void keys.write(new TextEncoder().encode(data)));
term.onResize(({ rows, cols }) => void shell.resize({ rows, columns: cols }));
```

## Building images

```sh
npx lowland build --package busybox --package curl \
  --file ./build/app:/usr/local/bin/app:0755 \
  --output app.erofs
```

`lowland build` builds a system image from apk packages and host files. It
takes the same options as `buildImage()` from `@lowland/image/build`, as
flags:

- `-p`, `--package <name|path>` installs a package by name, or from a local
  `.apk` file. Repeat it for each package.
- `-f`, `--file <host:guest[:mode]>` copies a host file or directory into the
  image, with an optional octal mode.
- `-l`, `--link <guest=target>` creates a symbolic link.
- `--format` is `erofs` (the default) or `ext4`.
- `--compression` is `deflate` (the default), `lzma`, or `none`, and applies
  to EROFS only.
- `--label` sets the filesystem label, `LOWLAND_ROOT` by default.
- `--size` sets the image size, such as `64M`. It defaults to `256M`.
- `-o`, `--output <file>` is the image file to write.

Run `npx lowland build --help` for a summary. `lowland` exits 125 when it
fails, such as for an argument error or a failed build.

## License

MIT
