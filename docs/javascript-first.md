# JavaScript-first repository design

Status: accepted

This document describes the intended package API, repository layout, artifact
boundary, and development workflow. It is deliberately a design document, not
an implementation compatibility plan: the new packages can replace the current
API without preserving its multiple machine constructors.

## Principles

- There is one machine concept and one function that boots it.
- pnpm owns JavaScript dependencies, builds, and test orchestration.
- Recipes, built by `lowland build`, own userspace programs, filesystem images
  and the package repository.
- Nix owns what recipes can't build yet: the kernel, the guest agent, the
  compiler and BusyBox that recipes start from, and their tests.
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
packages/                  JavaScript workspace
  lowland/                 lowland: machine, devices, network, guest client, build
                           system and command, with the guest agent in agent/ and
                           the packages in src/pkgs/
  browser-tests/           the library in Chromium, Firefox and WebKit
  runner/                  a machine in a terminal, for development

apps/                      deployables, with the artifacts they own
  site/                    low.land: browser application, image, package repository
  bridge-site/             the *.localhost.low.land bridge

distro/                    what Nix still builds
```

`packages/` should look and behave like an ordinary pnpm workspace. `apps/`
contains deployable applications rather than reusable packages. Both import the
library by the names it exports, which lead to its source here and to compiled
modules in the npm package.

Directories follow ownership, not audience: the native artifacts and disks that
only one package uses, and the tests of a subject, live beside it.

## Package factoring

One package, `lowland`, holds the host library. Its parts are directories with
their own entry points rather than packages, because they are released
together and share the binary structure helpers in `src/bytes`, which are not
exported.

### `lowland/machine`

This part owns the host side of the kernel boundary:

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
continues to load it with `new URL("../../vmlinux.wasm", import.meta.url)`; callers
never pass a URL, byte array, or `WebAssembly.Module`.

### `lowland/guest`

This part owns one optional integration: the Lowland guest agent.

- The host protocol client exposes the existing process, filesystem and syscall
  APIs. Networking is a separate part, `lowland/network`.
- It ships the agent as an initramfs asset.
- `guestAgent()` returns a machine plugin provider. `init()` on it connects to a
  booted machine and returns the guest API.
- It does not boot machines, re-export kernel devices, or ship BusyBox.

The agent executable is PID 1 in its initramfs. It mounts `devtmpfs` and serves
the host protocol. The host mounts everything else.

### `lowland`

This is the product facade and the package behind `npx lowland`. It combines the
canonical kernel, guest agent, entropy, and console integrations. It
owns ergonomic defaults and coordination, but it does not fork the underlying
guest API or introduce another machine implementation.

The JavaScript facade is stateful because a `Linux` value represents one live
Linux environment. The CLI is intentionally one-shot and stateless; persistence
exists only where the caller explicitly supplies a persistent disk or mounted
host filesystem.

## Kernel API

The ordinary entry point remains small:

```ts
export interface BootMachineOptions {
  cpus: number;
  args?: readonly string[];
  plugins?: readonly MachinePluginInput[];
  /** Low-level custom-embedding support; canonical packages boot from disks. */
  initcpio?: ArrayBufferView | PromiseLike<ArrayBufferView>;
  signal?: AbortSignal;
}

export type MachineExit =
  | { reason: "poweroff" | "reboot" | "kill" }
  | { reason: "crash"; error: unknown };

export interface Machine extends AsyncDisposable {
  readonly memory: WebAssembly.Memory;
  readonly exited: Promise<MachineExit>;
  close(): Promise<void>;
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

The advanced plugin surface can live at `lowland/machine/plugin`:

```ts
export const machinePlugin: unique symbol;

export interface MachinePluginProvider {
  [machinePlugin](): MachinePlugin;
}

export type MachinePluginInput = MachinePlugin | MachinePluginProvider;

export interface MachinePlugin {
  configure(setup: MachineSetup): void | Promise<void>;
  booted?(machine: Machine): void | Promise<void>;
}

export interface MachineSetup {
  readonly args: KernelArguments;
  readonly devices: MachineDevices;
  readonly bootConsole: ReadableStream<Uint8Array>;
}
```

`bootMachine()` normalizes a provider by checking for `machinePlugin`, runs
each `configure()` callback against a private in-progress setup, boots once,
then awaits each `booted()` callback. The setup value is not sealed or exposed
on the resulting machine; plugin authors are responsible for not retaining and
misusing a configure-only value.

Simple devices can implement the plugin protocol themselves. A logical
integration can contribute multiple devices and kernel arguments.
The protocol does not mix capabilities into `Machine`: callers invoke guest
operations on the object that `agent.init(machine)` resolves to.

```ts
const agent = guestAgent();

await using machine = await bootMachine({
  cpus: 1,
  plugins: [agent, image, entropyDevice(), consoleDevice(terminal)],
});

const guest = await agent.init(machine);
// Mount the image and enter it, then:
const result = await guest.run(["uname", "-a"]);
```

The block-storage primitive stays reusable. A range-request-backed disk should
be named for what it does, such as `fetchDisk()`, and live in a focused subpath;
it should not be called a root disk.

Every virtio device exposes a generic `closed` lifecycle promise. Integrations
that own resources alongside a device bind their cleanup to that promise; the
transport must not grow device-specific hooks such as an Ethernet `onClose`.

## Block-root boot contract

The kernel runs the agent from an initramfs that holds only the agent. The host
connects to it, mounts the system image and calls `enterRoot()`, which moves
`/dev`, `/proc` and `/sys` into the image and makes it the root. The initramfs is
then no longer visible. The agent looks for no disk: which one to mount, and how,
is the application's choice.

The live site mounts its EROFS image as the lower layer of an overlay, so the
system behaves like a normal writable root for one boot without claiming
persistence. It also attaches an unformatted persistent block device; the
installer creates its ext4 filesystem inside the guest. Once installed, the site
mounts that disk directly. A `?live=1` recovery boot does not attach an existing
installed disk.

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

  readonly fs: GuestFileSystem;

  run(args: readonly string[], options?: RunOptions): Promise<RunResult>;
  spawn(args: readonly string[], options?: SpawnOptions): Promise<Process>;
  close(): void;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface LinuxOptions {
  plugins?: readonly MachinePluginInput[];
}
```

`run()` is the foreground convenience operation and returns collected status
and output. `spawn()` returns a live process with streaming standard I/O. Both
take a complete argv array; neither combines an `argv[0]` parameter with a
second arguments array. The facade forwards extra plugins but does not expose
a special image option.

## CLI shape

```text
Usage: lowland [options] [--] [command...]

Run a command in a fresh Linux machine. With no command, start a shell.

Options:
  --mount <host:guest>  Mount a host directory into the machine (repeatable)
  --disk <path>         Attach a persistent block device (repeatable)
  --cwd <path>          Set the command working directory
  --env <name=value>    Set an environment variable (repeatable)
  -h, --help            Show help
  -v, --version         Show the version
```

The command's stdin, stdout, stderr, and exit status are proxied directly. Each
invocation creates and closes one machine. There is no daemon, instance name,
implicit state, or low-level emulator switch in the product CLI. Kernel tests
use the lower-level JavaScript API rather than turning product flags into a
second testing API.

Command mode uses ordinary pipes and preserves separate stdout and stderr.
No-command interactive shell mode uses a guest PTY so terminal signals, job
control, and resize events have real terminal semantics.

## Artifacts and development

There is one explicit bridge from Nix into the JavaScript workspace:

```text
pnpm artifacts
```

It builds and copies the native artifacts the packages ship as regular ignored
files to their owning packages: the kernel wasm and the guest agent's initramfs. It
does not create store symlinks, provenance sidecars, or an alternative
downloader. Disks are not artifacts: `lowland build` and the tests build them
from recipes, and keep them in the same store.

Normal iteration is then conventional:

```text
pnpm install
pnpm artifacts
pnpm check
pnpm --filter=lowland test
pnpm --filter=@lowland/site dev
```

The [contributing guide](../contributing.md) covers work on the kernel and the
toolchain.

## Tests and CI

Node's test runner and Playwright are the only test harnesses for JavaScript and
packages. The kernel's own tests boot without the guest agent, so a guest
regression cannot conceal a kernel or libc failure.

A package's tests declare the disks they boot in a `disks.ts` beside them. CI
builds those once, with the packages, and then runs each package's own
`check` and `test` scripts.

GitHub Actions jobs split the work for caching and deployment, and run the same
workspace scripts as a checkout does.

Networking is opt-in. `lowland/network` documents separate recipes for native
TCP networking in Node and Fetch-backed HTTP networking in browsers; the
zero-argument facade does not silently select either transport.

`pnpm pack` makes the npm package, and CI publishes it.
