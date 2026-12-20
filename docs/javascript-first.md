# JavaScript-first repository design

Status: accepted

This document describes the intended package API, repository layout, artifact
boundary, and development workflow. It is deliberately a design document, not
an implementation compatibility plan: the new packages can replace the current
API without preserving its multiple machine constructors.

## Principles

- There is one machine concept and one function that boots it.
- pnpm owns JavaScript dependencies, builds, and test orchestration.
- Nix owns C and C-derived toolchains, the kernel, userspace programs,
  filesystem images, reproducible release builds, and CI applications.
- Package-relative `new URL()` assets remain the zero-configuration contract in
  Node, browsers, bundlers, and unbundled applications.
- Devices are the kernel's extension mechanism. Plugins are the small amount of
  composition needed when one logical integration contributes several devices,
  kernel arguments, or post-boot work.
- Canonical machines boot from block devices. The kernel's initramfs ABI stays
  available for lower-level embeddings, but Lowland does not bundle or depend
  on an initramfs.
- The high-level product is easy by default, while each constituent part remains
  replaceable.

## Repository layout

```text
packages/                  JavaScript workspace; package.nix is each package's recipe
  bytes/                   @lowland/bytes (internal)
  kernel/                  @lowland/kernel
  guest/                   @lowland/guest, with the guest agent in agent/
  image/                   @lowland/image
  lowland/                 lowland facade and CLI

apps/                      deployables, with the artifacts they own
  site/                    low.land: browser application, image, boot files, deployment
  bridge-site/             the *.localhost.low.land bridge

distro/                    Nix package set (wasmpkgs)
  default.nix              the set: by-name/ auto-imported, plus bootstrap exceptions
  by-name/<name>/          one directory per package: recipe, patches, tests
  stdenv/                  how guest code is compiled: platform, toolchain, sysroot
  build-support/           functions recipes call: apk, mkImage, vm-test, rust, node
```

`packages/` should look and behave like an ordinary pnpm workspace. `apps/`
contains deployable applications rather than reusable packages. `distro/` is
not a second application framework: it supplies native artifacts to the
workspace and applications, and provides reproducible wrappers around both.

Directories follow ownership, not audience. A JavaScript package's recipe and
the native artifacts only it uses live in its own directory; tests sit with
their subject as `passthru.tests`. "Toolchain" and "test helper" are roles,
not directories: a toolchain is a recipe built for the build machine, and a
test suite is a package that is not published. Each `distro/by-name/<name>/`
is self-contained (nothing in it refers outside it), its name is the
attribute name and the APK name, and the APK repository publishes every
by-name package whose metadata does not opt out.

## Package factoring

### `@lowland/bytes`

This internal package contains the binary structure and byte-buffer helpers
used by the kernel and guest packages. Applications must not import it. Its
README states that it has no compatibility promise.

It remains a private workspace package. Each published package that uses it
lists it in `bundledDependencies`, so its release tarball contains a private
copy and no separate `@lowland/bytes` release or version coordination is
required.

### `@lowland/kernel`

This package owns the host side of the kernel boundary:

- the packaged `vmlinux.wasm`;
- WebAssembly memory and worker lifecycle;
- device-tree construction;
- virtio transports and devices;
- host filesystem adapters for Node and browsers;
- the machine plugin protocol; and
- the sole low-level boot function.

The TypeScript source currently published from the Linux checkout moves here.
The GPL kernel and other compiled sources remain in the Linux repository. This
repository materializes the resulting `vmlinux.wasm` as a regular ignored file
next to the JavaScript package before development or packaging. The library
continues to load it with `new URL("./vmlinux.wasm", import.meta.url)`; callers
never pass a URL, byte array, or `WebAssembly.Module`.

### `@lowland/guest`

This package owns one optional integration: the Lowland guest agent.

- The host protocol client exposes the existing process, filesystem, syscall,
  and networking APIs.
- The package ships the agent boot disk as an EROFS asset.
- `guestAgent()` returns the agent API and is also a machine plugin provider.
- It does not boot machines, re-export kernel devices, or ship BusyBox.

The agent executable is PID 1 on its EROFS filesystem. It mounts `devtmpfs`, `devpts`,
`proc`, `sysfs`, and writable temporary filesystems itself, then serves the
host protocol. This makes it a small bootloader and control plane without an
additional CPIO archive or second copy of libc.

### `@lowland/image`

This is the canonical, separately replaceable userspace image. Its userspace is
built from the Alpine-style APK package graph and includes BusyBox and apk-tools.
It contains a small JavaScript module, declarations, and package-relative image
assets. It is a machine plugin provider. It attaches the image but does not
choose whether the machine is temporary or persistent.

The site derives its own image from the same package graph and the same
`mkImage` constructor, but is not required to ship the exact canonical image.
It adds site content such as its message of the day. The site or the `lowland`
facade, not the image package, selects the storage implementation.

Nix should expose a helper for producing another npm package with the same
shape from any `mkImage` result. An image is not intrinsically the kernel root
device: the same abstraction can be attached as any block device.

### `lowland`

This is the product facade and the package behind `npx lowland`. It combines the
canonical kernel, guest agent, image, entropy, and console integrations. It
owns ergonomic defaults and coordination, but it does not fork the underlying
guest API or introduce another machine implementation.

The JavaScript facade is stateful because a `Linux` value represents one live
Linux environment. The CLI is stateless: each `lowland run` is one-shot, and persistence exists
only where the caller explicitly supplies a persistent disk or mounted host
filesystem.

## Kernel API

The ordinary entry point remains small:

```ts
export interface BootMachineOptions {
  cpus: number;
  args?: readonly string[];
  plugins?: readonly MachinePluginInput[];
  /** Low-level custom-embedding support; canonical packages boot from disks. */
  initcpio?: ArrayBufferView | PromiseLike<ArrayBufferView>;
}

export interface Machine extends AsyncDisposable {
  readonly memory: WebAssembly.Memory;
  readonly closed: Promise<void>;
  close(): void;
}

export function bootMachine(options: BootMachineOptions): Promise<Machine>;
```

`cpus` is mandatory at the low-level boundary so callers make scheduling and
resource policy explicit. The zero-argument `Linux.create()` facade may choose
one CPU as product policy; applications such as the site choose explicitly.
Caller-supplied kernel arguments remain explicit top-level policy.
There is no `rootfs` or privileged `image` option. `initcpio` preserves the
kernel's low-level initramfs handoff for custom embeddings and focused kernel
tests, but canonical packages do not use it. A disk is a device supplied by a
plugin like any other integration.

The advanced plugin surface can live at `@lowland/kernel/plugin`:

```ts
export const machinePlugin: unique symbol;

export interface MachinePluginProvider {
  [machinePlugin](): MachinePlugin;
}

export type MachinePluginInput = MachinePlugin | MachinePluginProvider;

export interface MachinePlugin {
  configure(setup: MachineSetup): void | Promise<void>;
  booted?(machine: Machine): void | Promise<void>;
  closing?(): void | Promise<void>;
}

export interface MachineSetup {
  readonly args: KernelArguments;
  readonly devices: MachineDevices;
  readonly bootConsole: ReadableStream<Uint8Array>;
}
```

`bootMachine()` normalizes a provider by checking for `machinePlugin`, runs
each `configure()` callback against a private in-progress setup, boots once,
then awaits each `booted()` callback. A guest-agent provider can therefore add
its EROFS and vsock devices during configuration and make `bootMachine()`
resolve only once the agent answers. The setup value is not sealed or exposed
on the resulting machine; plugin authors are responsible for not retaining and
misusing a configure-only value.

Simple devices can implement the plugin protocol themselves. A logical
integration can contribute multiple devices and kernel arguments.
The protocol does not mix capabilities into `Machine`: callers invoke guest
operations on the object returned by `guestAgent()`.

```ts
const agent = guestAgent();

await using machine = await bootMachine({
  cpus: 1,
  plugins: [agent, image, entropyDevice(), consoleDevice(terminal)],
});

const result = await agent.run(["uname", "-a"]);
```

The block-storage primitive stays reusable. A range-request-backed disk should
be named for what it does, such as `fetchDisk()`, and live in a focused subpath;
it should not be called a root disk or coupled to the image package.

Every virtio device exposes a generic `closed` lifecycle promise. Integrations
that own resources alongside a device bind their cleanup to that promise; the
transport must not grow device-specific hooks such as an Ethernet `onClose`.

## Block-root boot contract

The canonical host path does not supply an initramfs. The kernel first boots a
small agent filesystem:

```text
root=PARTLABEL=LOWLAND_AGENT rootfstype=erofs ro rootwait init=/init
```

The agent runs as PID 1. It mounts `devtmpfs`, `devpts`, `proc`, and `sysfs`.
It then finds the system image and mounts it. It moves the required virtual
filesystems into the new root and calls `pivot_root`. It then unmounts the agent
filesystem. Programs in the system cannot browse the agent files. The running
agent can remain visible through normal process information in `/proc`.

The agent finds the system image by filesystem label. It recognizes EROFS and
ext4, and requires exactly one attached filesystem labeled `LOWLAND_ROOT`. It
fails boot if that label is absent or appears more than once. It does not use
virtio device order, a kernel argument, or information returned by
`devices.add()` to choose a disk. `LOWLAND_AGENT` identifies the private boot
disk and cannot be mistaken for the system image.

Read-only roots get an overlay. EROFS is always read-only, and an ext4
filesystem is read-only when its block device is. The agent mounts a read-only
root beneath a temporary OverlayFS upper layer, so the system behaves like a
normal writable root for one boot without claiming persistence. An ext4
filesystem on a writable block device is persistent and mounts read-write
directly. There is no option to disable the overlay. A read-only ext4 root is
mounted without replaying its journal, so it shows the filesystem as of its last
checkpoint.

The canonical live site attaches one `LOWLAND_ROOT` EROFS image, which the
agent mounts beneath the temporary overlay. It also attaches an unformatted
persistent block device; the installer creates and labels its ext4 filesystem
inside the guest. Once
installed, the site does not attach the live EROFS image and mounts only that
`LOWLAND_ROOT` ext4 disk directly. A `?live=1` recovery boot does not attach an
existing installed disk, because exposing it alongside the live image would
create two roots with the canonical label. The private agent filesystem is
attached in both cases and is never copied into the installed system.

EROFS is the canonical immutable-image format. SquashFS remains enabled in the
kernel for other embedders, but the canonical packages do not produce or ship
a SquashFS system image. Persistent storage is site or facade policy; the image
builder only constructs filesystems and does not decide how they are stored or
layered.

Linux retains its initramfs support and the host/kernel handoff ABI for custom
embeddings. The canonical packages do not materialize or bundle an initramfs.
The device-tree handoff already uses a size-query/copy protocol. The remaining
fixed-capacity initramfs handoff should eventually use the same protocol; that
kernel improvement is independent of the package migration.

## High-level JavaScript API

`Linux` is a real class with a private constructor, because it owns a live
machine and coordinated integrations. Construction is asynchronous and
zero-argument creation is the primary path.

```ts
export class Linux implements AsyncDisposable {
  private constructor(/* live components */);

  static create(options?: LinuxOptions): Promise<Linux>;

  readonly fs: FileSystem;
  readonly network: NetworkAttachment | undefined;
  readonly closed: Promise<void>;

  run(argv: readonly string[], options?: ExecOptions): Promise<RunResult>;
  spawn(argv: readonly string[], options?: ExecOptions): Promise<ChildProcess>;
  close(): void;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface LinuxOptions {
  image?: ImageSource;
  disks?: readonly { source: ImageSource; path: string; readOnly?: boolean }[];
  mounts?: readonly { source: FS; path: string; readOnly?: boolean }[];
  network?: Network;
  cpus?: number;
  plugins?: readonly MachinePluginInput[];
}
```

`run()` is the foreground convenience operation and returns collected status
and output. `spawn()` returns a live process with streaming standard I/O. Both
take a complete argv array; neither combines an `argv[0]` parameter with a
second arguments array. Both reuse the guest agent's `ExecOptions`, `RunResult`,
and `ChildProcess` rather than defining parallel types. Their `terminal`
option runs a command on a guest pseudoterminal, as `lowland run` does for a
terminal, so a page can attach a shell to a terminal emulator such as xterm.js
and forward its resizes with `ChildProcess.resize()`.

The options are the `lowland run` flags in object form, but they take objects
rather than host paths, so `Linux` runs unchanged in Node and in browsers. Only
the CLI is Node-specific: it turns paths into these objects and checks them
before boot. `image` accepts any source `rootImage()` accepts and is always
attached read-only beneath a tmpfs overlay, so a `Linux` never writes to its
root image. `disks` take the same sources, attach EROFS or ext4 images, and
mount them at guest paths, persisting ext4 writes unless `readOnly` is set. The
guest reads each disk's filesystem type from its superblock. `mounts` take any
virtio-fs backend, such as `NodeFS` for a host directory or `BrowserFS` for
the origin private file system. `network` takes a network from
`createNetwork()`, which `Linux` attaches its guest agent to. Further plugins
follow the facade's own devices. Commands run in `/` unless their `cwd` says
otherwise. Disposing a `Linux` flushes and unmounts its disks before closing
the machine, so their writes reach their sources; `close()` stops it
immediately.

## CLI shape

The `lowland` command has subcommands, so it can grow without overloading one
set of flags. There are two:

```text
Usage: lowland <command> [options]

Commands:
  run    Run a command in a fresh Linux machine
  build  Build a system image from apk packages and host files
```

`run` executes one command, or a shell when no command is given, in a fresh
machine:

```text
Usage: lowland run [options] [--] [command...]

Options:
      --image <path>             Boot this root image instead of the canonical one
      --disk <path:guest[:ro]>   Attach a disk image and mount it (repeatable)
  -v, --mount <host:guest[:ro]>  Share a host directory into the machine (repeatable)
  -w, --cwd <path>               Set the command working directory (default: /)
  -e, --env <name[=value]>       Set or pass through an environment variable (repeatable)
      --cpus <count>             Boot this many virtual CPUs (default: 1)
      --network <none|host>      Connect the machine to the host's network (default: none)
  -t, --tty                      Run the command on a terminal; stdin must be one
```

The short flags follow `docker run`. `--network host` gives the guest a
network whose TCP connections and DNS lookups go out through the host, with
the gateway address reaching the host's loopback. There is no network by
default.

`build` produces an image file that `run --image`, `rootImage(source)`, or any
block device can use. Its flags mirror `buildImage()` from `@lowland/image/build`
one-to-one: `--package`, `--file host:guest[:mode]`, `--link guest=target`,
`--format`, `--label`, `--size`, `--compression`, and `--output`. The JavaScript
options object and these flags are the only build inputs. There is no build
file, no imperative build step, and no layer model: an image is declared as a
set of packages, files, and links, like `mkImage`.

Images are ordinary files named by path. There is no daemon, image store,
registry, tag, container name, or implicit state, so the CLI has no commands to
list, pull, push, or remove them. Each `run` creates and closes one machine.
The root image is always read-only beneath a tmpfs overlay, whether it is EROFS
or ext4, so running an image never changes it. Persistence exists only where
the caller asks for it, through `--disk` or `--mount`. There is no low-level
emulator switch in the product CLI. Kernel tests use the lower-level JavaScript
API rather than turning product flags into a second testing API.

`run` proxies the command's stdin, stdout, stderr, and exit status directly.
Every `lowland` command shares one exit status convention, `docker run`'s.
125 is lowland's own failure, including argument errors, a failed build, and a
machine that cannot run. `lowland run` reports 126 and 127 when the command
cannot be executed or is not found, 128 plus the signal number when a signal
kills it, and otherwise the command's own status.
Command mode uses ordinary pipes and preserves separate stdout and stderr.
With no command, `lowland run` starts `sh`. When stdin is a terminal, the
shell runs on a guest pseudoterminal of the host terminal's size, so it is
interactive and has job control. `-t` does the same for a given command, like
`docker run -it`, and fails when stdin is not a terminal. There is no `-i`:
standard input is always connected. On a terminal, lowland puts the host
terminal in raw mode until the command exits, restoring it even when lowland
fails or is signalled, so Ctrl-C, Ctrl-Z, and Ctrl-D go to the guest's line
discipline rather than to lowland. Host window size changes resize the guest
terminal, `TERM` defaults to `xterm`, and SIGINT, SIGTERM, and SIGHUP sent to
lowland go to the command. Standard error shares the terminal with standard
output, as it does on any terminal. When stdin is not a terminal, the shell runs over pipes.

`@lowland/image` remains a library without a command of its own. `lowland`
depends on it and owns every command-line entry point.

## Artifacts and development

There is one explicit bridge from Nix into the JavaScript workspace:

```text
pnpm artifacts
```

It builds and copies the native artifacts the packages ship as regular ignored
files to their owning packages: the kernel wasm and the guest-agent EROFS. It
does not create store symlinks, provenance sidecars, or an alternative
downloader. Test images are not artifacts: tests read them from
`$LOWLAND_TEST_ASSETS`, and build `.#test-assets` themselves when it is unset.

Normal iteration is then conventional:

```text
pnpm install
pnpm artifacts
pnpm test
pnpm build
```

Kernel iteration uses the already-supported lazy `fetchurl` override approach:
build a local Linux checkout with a Nix expression and copy its package output
into `packages/kernel/`. Other native dependencies use the same package-scope
override pattern. The contributing guide should contain concrete recipes for
JavaScript-only work, kernel worktrees, userspace packages such as BusyBox, and
toolchain work.

## Tests and CI

Node's test runner is the single test harness. Tests import and exercise the
published JavaScript surfaces and name their required native artifacts as
ordinary URLs. Early platform tests still boot a tiny test-specific EROFS image
and inspect console assertions without the guest agent, so a guest regression
cannot conceal a kernel or libc failure.

Nix builds individual test assets into one fixed layout, `.#test-assets`
(`distro/build-support/node/test-assets.nix`), and `scripts/test-assets.ts` is the only code
that finds them. Each Nix check gets a link farm of just the assets it reads,
and runs the package's own `pnpm check` and `pnpm test` against the source
tree, Playwright suites included, rather than maintaining a parallel VM-test
protocol.

GitHub Actions remains split into jobs appropriate to caching and deployment,
but each YAML job delegates its behavior to a locally runnable Nix app, for
example `nix run .#check`, `nix run .#publish-npm`, or
`nix run .#publish-site`. The existing APK repository publication, production
deployment, pull-request previews, immutable asset URLs, and useful per-check
statuses remain product requirements. Shell tooling needed by those jobs is
packaged with `writeShellApplication` instead of being reimplemented inline in
YAML.

Networking is opt-in. `@lowland/guest` documents separate recipes for native
TCP networking in Node and Fetch-backed HTTP networking in browsers; the
zero-argument facade does not silently select either transport.

Release tarballs are assembled by Nix from pnpm-built JavaScript plus the exact
native artifacts, checked as ordinary npm packages, and published by the Nix
CI application.

## Migration sequence

1. Move the kernel host TypeScript into `packages/kernel`, materialize its wasm
   artifact, and remove the dangling workspace checkout dependency.
2. Introduce `bootMachine()` and the symbol-based plugin protocol; adapt virtio
   devices as plugins without changing their device APIs.
3. Boot every canonical low-level test from a block device while retaining the
   kernel initramfs ABI for non-canonical embeddings.
4. Make the guest agent a PID-1 EROFS plugin and retain its capabilities on
   the agent object.
5. Define the image-to-`/root` association, publish the minimal image package
   shape, and add the Nix image-to-npm helper.
6. Build the `Linux` facade and the `lowland` CLI.
7. Make pnpm authoritative for JavaScript builds and Node tests; add the single
   artifact materialization command.
8. Move native packages and tooling under `distro/`, move the browser app under
   `apps/site`, and retain its repository and deployment pipeline.
9. Replace CI shell with small job-specific Nix applications, then rewrite the
   contributor and architecture documentation against the finished workflow.
10. Publish the new `@lowland/*` packages. The differently named historical npm
    packages can be archived independently and need not be deleted atomically.

Each step should leave one authoritative canonical path behind. The external
checkout link is deleted when the kernel host source moves. Initramfs remains a
supported low-level kernel capability, not a second canonical package workflow.
