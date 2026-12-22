# Hello from Linux

Build a C program into a Linux filesystem and boot it in Node and a browser.
The program calls `uname` inside the guest. Both hosts should print
`Hello from Linux on wasm!`.

## Build the image

Use [Nix](https://nixos.org/download/) with flakes enabled and Node.js
24.20 or a later 24 release, or Node.js 26.7 or later.

```sh
nix build .#image -o public/hello.erofs
```

On macOS, configure a
[Linux builder](https://nixos.org/manual/nixpkgs/unstable/#sec-darwin-builder)
and add `--system aarch64-linux` to the Nix build commands, or
`--system x86_64-linux` for an Intel builder.

## Run it

```sh
npm install
npm run boot
npm run dev
```

Open the local URL Vite prints. Change the greeting in `hello.c`, repeat the
image build and reload the page. The same change appears the next time you
run `npm run boot`.

When trying a version of Lowland that has yet to reach npm, replace
`npm install` with this command. It uses the runtime from the SDK revision
pinned by `flake.lock`.

```sh
runtime=$(nix build --no-link --print-out-paths .#lowland)
npm install --no-save "$runtime/package.tgz"
```

Both hosts call `hello(image)` in `hello.mjs`. Node opens
`public/hello.erofs` with `fileStorage`. The browser fetches `hello.erofs`
from the same server as the page and wraps it in `blobStorage`. The guest runs `/bin/hello`, and the host gets its exit status
and output before shutting the machine down.

## Share the program as an APK

The template exposes `apk = wasmpkgs.mkApk hello;`. Build that output to
get the same package that goes into the image.

```sh
nix build .#apk
npx lowland image -p ./result/hello-1.0-r0.apk -o standalone.erofs
npx lowland run --image standalone.erofs hello
```

Only the first command needs Nix. Someone with the APK and the installed
`lowland` package can run the other two offline. This image contains just
`hello`. To try it on the page, write it to `public/hello.erofs` in a fresh
copy of the template.

Local APKs are unsigned. Use files you trust and include any runtime
dependencies in the image.

## Publish the page

```sh
npm run build
npm run preview
```

Serve `dist/` over HTTPS. Lowland's workers share memory, so the page needs
[cross-origin isolation](https://github.com/tombl/distro/blob/main/docs/limits.md#browsers-and-nodejs). Vite sets the
headers for development and preview. The build copies `public/_headers`
for hosts that support it. On other hosts, set these response headers.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

## Port a program

- `nix build .#hello` builds the program alone. The guest `stdenv` in
  `package.nix` cross-compiles for Linux on Wasm. The prefix is `/` and
  `DESTDIR` is the output directory, so `make install` writes `$out/bin/hello`.
- For another program, change `src` and add its library dependencies to
  `buildInputs`. Include new source files in the fileset when building from
  this directory. If you're using Git, stage new files so Nix sees them.
- `flake.nix` builds the EROFS image with `mkImage`. Add other packages
  alongside BusyBox and `hello` and change the command in `hello.mjs`.

See the [software recipes](https://github.com/tombl/distro/blob/main/docs/recipes/software.md) for
building by hand and packaging an existing project.
