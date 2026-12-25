# The library's public API, before the release

Written on 25 December 2026. It covers what `packages/lowland/package.json` exports on
[#691](https://github.com/tombl/distro/pull/691) (`cc7abdb8`), what
`runtime/machine-values-3` (`6cf5ec1c`) changes, and what the networking plan's
PRs 5 ([#716](https://github.com/tombl/distro/pull/716)) and 6 (not written yet)
add.

No API was changed for this.

## Where to start

- The API is in good shape. Most of what looks wrong today is already fixed by
  the machine-values branch, networking PR 6 or #692.
- The approved API of #549 has parts that no open PR brings back. They're listed
  under [Approved, and not on its way](#approved-and-not-on-its-way). Decide on those
  before the release, because two of them rename things.
- Someone's first package takes 22 minutes, because GNU make is compiled first ([details](#trying-it-as-a-stranger)).
  A finished make belongs in the seed, or in a store that the library knows. That isn't an API
  question, so it isn't one of the ten.
- The ten problems are [below](#problems), worst first.

## Every export

"Who" says who needs it: **all** users, **some** users with a certain job,
**device** authors, **package** authors, **types** that only appear in signatures, or
**us** for things only our own code uses. "Fits" says whether name, options and errors
match the rest. A number is a problem below. Every export now has a comment
([#718](https://github.com/tombl/distro/pull/718)), so there's no column for that: "JSDoc" lists what still
can't be learnt from it.

### `lowland/machine`

| Export                                           | What it is                                        | Who    | Fits                                                                 | JSDoc |
| ------------------------------------------------ | ------------------------------------------------- | ------ | -------------------------------------------------------------------- | ----- |
| `bootMachine()`                                  | Starts Linux in workers                           | all    | yes                                                                  |       |
| `BootMachineOptions`                             | `cpus`, devices, arguments, initramfs             | all    | yes                                                                  |       |
| `Machine`                                        | The running machine: `exited`, `close()`          | all    | yes                                                                  |       |
| `MachineExit` (machine values)                   | Why it ended                                      | all    | yes                                                                  |       |
| `MachinePanicError`                              | The kernel panicked                               | some   | yes                                                                  |       |
| `Device`                                         | Anything to give `bootMachine()`                  | types  | same as `VirtioDevice` today; machine values makes it the wider type |       |
| `InitramfsArchive` (machine values)              | One cpio archive                                  | types  | yes                                                                  |       |
| `virtioDevice()`                                 | A device of your own                              | device | yes                                                                  |       |
| `VirtioDevice`                                   | A device with a virtio transport                  | types  | yes                                                                  |       |
| `VirtioDriver`                                   | What `virtioDevice()`'s function returns          | device | yes                                                                  |       |
| `VirtioContext`                                  | What that function gets                           | device | yes                                                                  |       |
| `VirtioTransport`                                | The half that the machine talks to                | types  | 5: `attach()` is for the machine                                     |       |
| `Virtqueue`, `VirtqueueChain`, `VirtqueueBuffer` | A queue, a request in it, a piece of guest memory | device | yes                                                                  |       |
| `RxQueue`                                        | A queue of buffers waiting for data               | device | yes                                                                  |       |
| `workerDevice()`                                 | Uses a device that runs in another worker         | some   | yes                                                                  |       |
| `serveDevice()`, `serveDeviceError()`            | The worker's side of it                           | some   | yes                                                                  |       |
| `Endpoint`                                       | A worker or port                                  | types  | yes                                                                  |       |
| `bootConsole`                                    | Early kernel output, as a plugin                  | some   | gone in machine values: an option                                    |       |

The devices below move to `lowland/devices` with machine values.

| Export                                                                                            | What it is                              | Who    | Fits                                               | JSDoc                                       |
| ------------------------------------------------------------------------------------------------- | --------------------------------------- | ------ | -------------------------------------------------- | ------------------------------------------- |
| `blockDevice()`                                                                                   | A disk                                  | all    | 2: no `serial`                                     |                                             |
| `BlockStorage`                                                                                    | What backs a disk: `capacity`, `read()` | some   | yes                                                |                                             |
| `consoleDevice()`                                                                                 | The kernel's console                    | some   | yes                                                |                                             |
| `ConsoleDevice`                                                                                   | It, with `resize()`                     | some   | 10: `(columns, rows)`                              |                                             |
| `entropyDevice()`                                                                                 | Randomness for the kernel               | some   | yes                                                | What goes wrong without it                  |
| `fileSystemDevice()`                                                                              | Shares files                            | some   | yes                                                |                                             |
| `FSDeviceOptions`                                                                                 | `tag`, `cache`                          | types  | yes                                                |                                             |
| `FS`                                                                                              | A filesystem of your own                | device | 10: `FS` here, `FileSystem` in the guest           |                                             |
| `FSAttributes`, `FSSetAttributes`, `FSStat`, `FSTimestamp`, `FSDirectoryEntry`, `FSCreateContext` | What its methods take and return        | types  | yes                                                |                                             |
| `FSError`, `FSErrorCode`                                                                          | A failure the guest should see          | device | 1: has `errno` but no `code`                       |                                             |
| `ethernetNetwork()`                                                                               | A switch                                | some   | yes; moves to `lowland/network` in networking PR 6 |                                             |
| `EthernetNetwork`, `EthernetPort`, `MacAddress`                                                   | It, its ports, an address               | types  | yes                                                |                                             |
| `ethernetDevice()`, `EthernetDevice`, `EthernetDeviceOptions`                                     | A network card                          | some   | becomes `networkDevice()` in networking PR 6       |                                             |
| `vsockDevice()`                                                                                   | Sockets between guest and host          | some   | 6                                                  |                                             |
| `VsockDevice`, `VsockListener`, `VsockConnection`                                                 | It, a listener, a connection            | some   | 6                                                  | Which ports the agent takes (1024 and 1025) |

### `lowland/machine/plugin`

`MachinePlugin`, `MachinePluginInput`, `MachinePluginProvider`, `machinePlugin`,
`MachineSetup`, `MachineDevices`, `MachineInitramfs` and `KernelArguments`. Nobody
needs them, and machine values deletes the entry point. I left them out of the comment
work apart from what was there.

### `lowland/guest`

| Export                                                                                | What it is                                 | Who   | Fits                                         | JSDoc                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------ | ----- | -------------------------------------------- | -------------------------------------------- |
| `guestAgent()`                                                                        | Makes the agent                            | all   | yes                                          |                                              |
| `GuestAgent`                                                                          | A device with `init()` and `connect()`     | all   | yes                                          | When to use `connect()` rather than `init()` |
| `ConnectOptions`, `PowerOptions`                                                      | `signal`; how long to wait                 | types | yes                                          |                                              |
| `Guest`                                                                               | `run`, `exec`, `fs`, `mount`, `shutdown` … | all   | 3                                            |                                              |
| `Exec`, `ExecOptions`                                                                 | Starting a program                         | all   | 3: `lowland/build` has another `ExecOptions` |                                              |
| `ChildProcess`                                                                        | A running program                          | all   | 5: public constructor                        |                                              |
| `RunResult`, `CommandStatus`, `Signal`                                                | How it went                                | all   | yes                                          |                                              |
| `FileSystem`                                                                          | `guest.fs`                                 | all   | yes; it matches Deno's names                 |                                              |
| `FsFile`                                                                              | An open file                               | some  | 5: public constructor                        |                                              |
| `FileInfo`, `DirEntry`, `FileData`, `OpenOptions`, `WriteFileOptions`, `MkdirOptions` | What `guest.fs` takes and returns          | types | yes                                          |                                              |
| `SeekMode`                                                                            | Where to seek from                         | some  | yes                                          |                                              |
| `Mount`, `Unmount`, `MountOptions`                                                    | Mounting                                   | all   | yes                                          |                                              |
| `MountFlags`, `UnmountFlags`                                                          | Flags for it                               | all   | yes                                          |                                              |
| `SystemError`                                                                         | A failed system call                       | all   | 1                                            |                                              |
| `ProtocolError`                                                                       | The agent sent nonsense                    | us    | yes                                          |                                              |

### `lowland/network`

| Export                                                              | What it is                            | Who   | After #716 and networking PR 6                                                         |
| ------------------------------------------------------------------- | ------------------------------------- | ----- | -------------------------------------------------------------------------------------- |
| `createNetwork()`, `Network`, `NetworkOptions`, `NetworkAttachment` | A subnet with a host on it            | all   | Gone. `ethernetNetwork()`, `ipv4Host()`, `dhcpServer()` and `dnsServer()` replace them |
| `hostFetchNetwork()`                                                | HTTP from the guest becomes `fetch()` | all   | Becomes `httpToFetch()`                                                                |
| `guestFetchHandler()`, `GuestRequest`                               | `fetch()` to a server in the guest    | all   | Becomes `fetchToHttp()`                                                                |
| `TcpConnection`, `TcpSession`, `UdpConnection`                      | Streams of bytes or datagrams         | types | Stay                                                                                   |
| `TcpConnectOptions`, `UdpConnectOptions`                            | Where to connect                      | types | Lose `hostname`, which becomes an argument                                             |
| `NetworkAddress`                                                    | One end of a connection               | types | Stays                                                                                  |
| `networkDevice(network, { macAddress, dhcp })`                      | A network card                        | all   | New, in `lowland/devices`                                                              |
| `DnsResolver`, `DnsRecord`, `DnsRecordType`                         | How to answer names                   | some  | New in #716                                                                            |

The plan's names fit together: nouns make a thing, and `aToB` adapts. It needs four
calls (`ethernetNetwork`, `ipv4Host`, `dhcpServer`, `dnsServer`) where today needs one.
That's right for a library of parts, but it makes the networking recipe the most
important page of the docs. Errors are problem 4 in old and new.

### `lowland/build`

| Export                                                              | What it is                       | Who     | Fits                             | JSDoc                       |
| ------------------------------------------------------------------- | -------------------------------- | ------- | -------------------------------- | --------------------------- |
| `build()`, `BuildResult`                                            | Runs a description; its result   | all     | 5: `built`                       |                             |
| `BuildOptions`                                                      | Store, jobs, signal, progress    | all     | 5: `onStep`, `whole`, `executor` |                             |
| `BuildEvent`                                                        | Progress                         | some    | yes                              |                             |
| `Artifact`                                                          | Anything to build                | types   | 5: `source`                      |                             |
| `file()`, `host()`, `fetch()`, `symlink()`, `tree()`, `FileOptions` | Inputs                           | all     | 10: `fetch` hides the global one |                             |
| `union()`, `merge()`, `select()`                                    | Combine and pick                 | all     | yes                              |                             |
| `exec()`, `ExecOptions`                                             | A command as a build step        | package | 3                                |                             |
| `image()`, `prebuilt()`                                             | A tree from an image, or by hash | some    | yes                              | When you'd use `prebuilt()` |
| `integrity()`                                                       | Hash to integrity string         | package | yes                              |                             |
| `memoryStore()`, `httpStore()`, `overlayStore()`, `Store`, `Hash`   | Where results are kept           | all     | yes                              |                             |
| `Scratch`                                                           | Where caches are kept            | some    | yes                              |                             |
| `CommandFailure`                                                    | A step failed                    | some    | 10: not called an error          |                             |

### `lowland/pkgs`

41 packages, each a function: `apkTools`, `bash`, `btop`, `busybox`, `bzip2`,
`caCertificates`, `ccache`, `clang`, `coreutils`, `curl`, `diffutils`, `dropbear`,
`e2fsprogs`, `erofsUtils`, `file`, `filesystem`, `findutils`, `gawk`, `git`, `grep`,
`jq`, `less`, `lua`, `make`, `ncurses`, `openssl`, `patch`, `perl`, `pkgconf`,
`python3`, `quickjs`, `readline`, `sed`, `socat`, `sqlite3`, `tar`, `utilLinux`, `vim`,
`xz`, `zlib`, `zstd`. The reference takes each one's description from its recipe. They
fit, apart from `file`, which is also a function of `lowland/build`.

`pkgs.lib`:

| Export                                                                               | What it is                                    | Who     | Fits                  | JSDoc                                              |
| ------------------------------------------------------------------------------------ | --------------------------------------------- | ------- | --------------------- | -------------------------------------------------- |
| `pkg()`, `PackageOptions`, `Outputs`, `OutputOptions`, `Cache`, `ApkOptions`         | Defines a package                             | package | yes                   |                                                    |
| `Package`                                                                            | What it makes                                 | types   | 5: public constructor |                                                    |
| `ReservedOutputName`                                                                 | Names an output can't have                    | types   | yes                   |                                                    |
| `install()`                                                                          | Packages with all they need, as one tree      | all     | yes                   |                                                    |
| `source()`, `unpack()`, `patch()`, `Pin`, `SourceOptions`                            | Get a source ready                            | package | yes                   |                                                    |
| `cpio()`, `erofs()`, `ext4()` and their options                                      | A tree as an image                            | all     | yes                   |                                                    |
| `apk()`, `apk.repository()`, `apk.install()`, `ApkBuildOptions`, `RepositoryOptions` | APKs                                          | some    | yes                   | `apk.install()` isn't described where it is listed |
| `ccache()`                                                                           | A compiler cache                              | package | yes                   |                                                    |
| `stdenv()`                                                                           | What packages build on                        | package | yes                   |                                                    |
| `seed`, `seeds`, `shell`, `BUILD_ENV`                                                | The compiler and shell that builds start from | us      | 9                     |                                                    |

### `lowland/erofs`

| Export                                                                                                                                                            | What it is                                        | Who  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---- |
| `readImage()`, `ReadAt`, `ImageListing`, `ImageEntry`, `ImageEntryBase`, `ImageRange`                                                                             | Lists what is in an image, and where              | some |
| `packTree()`, `TreeEntries`, `PackNode`, `PackFile`, `PackDirectory`, `TreeSymlink`, `TreeWhiteout`                                                               | Writes a small image                              | some |
| `mountImage()`, `MountImageOptions`, `MountedImage`, `MountNode`, `MountDirectory`, `MountFile`, `MountSymlink`, `MountSpecial`, `MountAttributes`, `MountExtent` | Writes metadata for file data that lies elsewhere | us   |
| `concatStorage()`                                                                                                                                                 | Several parts as one disk                         | some |

It fits, and it's well documented. `mountImage()` doesn't mount anything: `imageMetadata()`
would say what it does. It isn't in the ten because few people will meet it.

### `lowland/node` and `lowland/browser`

| Export                     | What it is                      | Who  | Fits    |
| -------------------------- | ------------------------------- | ---- | ------- |
| `NodeFS`, `NodeFSOptions`  | A host directory to share       | all  | 5 and 7 |
| `BrowserFS`                | The same for a directory handle | all  | 5       |
| `diskStore()`, `DiskStore` | A store for `build()`           | all  | yes     |
| `diskScratch()`            | Caches for `build()`            | some | yes     |

## Can it be extended without a fork?

| To add                                            | How                                                             | Tried   |
| ------------------------------------------------- | --------------------------------------------------------------- | ------- |
| A kind of disk                                    | An object with `capacity` and `read()`                          | yes     |
| A filesystem                                      | An object with `FS`'s methods                                   | yes     |
| A device                                          | `virtioDevice()`, for the six IDs the kernel has drivers for    | yes     |
| A network                                         | A port on the switch                                            | no      |
| A place for build results                         | An object with `Store`'s methods                                | no      |
| A package, or another version of one's dependency | `pkgs.lib.pkg()`, and overrides                                 | in part |
| Another kernel                                    | `bootMachine({ kernel })`, with machine values                  | no      |
| Another agent, or none                            | Your own initramfs and `/init`. The agent's protocol is private | no      |

The hole is the kernel: a seventh kind of device, or any other driver, needs a kernel
of your own. The comment on `VirtioDriver.id` now says which six there are.

## Problems

Worst first. "Against" is the best case I found for leaving it alone.

### 1. A failed system call doesn't say what failed

`guest.fs`, `guest.mount()` and `guest.exec()` all reject with a `SystemError` whose
whole message is the code. A missing program, a missing `cwd` and a missing file look
the same. An errno that isn't in our list has no code at all: mounting a
filesystem type that the kernel doesn't have gives `E19`. `FSError`, its twin on the host's side, has an `errno` and no
`code`.

```js
await guest.exec(["make"], { cwd: "/src" });
// before: SystemError: ENOENT
// after:  SystemError: ENOENT: no such file or directory, chdir '/src'
//         { code: "ENOENT", syscall: "chdir", path: "/src" }
```

Node's errors have the same three properties. It adds properties and keeps `code`, so
nothing breaks.

_Against:_ it can be added after the release. I'd still do it first, because it's the
error that every new user meets. Runtime PR 4 touches these classes anyway.

### 2. A disk is found by its place in a list

```js
// before: adding a disk in front changes every name
await guest.mount("/dev/vda", "/system", { type: "erofs" });
// after
const disk = blockDevice(storage, { serial: "system" });
await guest.mount("/dev/disk/by-id/virtio-system", "/system", { type: "erofs" });
```

It was approved in #549 and no PR has it. Every recipe that boots shows the path, so
the choice spreads into users' code.

_Against:_ the longer path is worse to read in the common case of one disk, and
`/dev/vda` keeps working either way.

### 3. `exec` means two things, and the approved name is `spawn`

`guest.exec()` starts a program and returns while it runs. `exec()` in `lowland/build`
describes a build step. Both modules export an `ExecOptions`, with different fields.
In Node.js, `exec()` runs a line of shell and waits, and `spawn()` does what ours does:
`guest.exec("ls -l")` fails with `ENOENT`.

```js
// before
const child = await guest.exec(["make"]);
// after
const child = await guest.spawn(["make"], { stdio: ["null", log, "stdout"] });
```

`spawn` was approved in #549 with `stdio`, `terminal` and `input`, and no PR has it.
The rename is the part that can't wait for after the release.

_Against:_ docs, tests and the site all say `exec` today, and Docker's `exec` is close
to ours.

### 4. A failed connection has no code

A guest's server takes a moment to start, so everyone writes a retry loop. They all
get a plain `Error`, so the loop can't tell "not listening yet" from "no such guest" or
a mistake of its own.

```js
// before
catch (error) { if (error.message !== "guest reset TCP connection") throw error; }
// after
catch (error) { if (error.code !== "ECONNREFUSED") throw error; }
```

The other two are `ETIMEDOUT` (#709 adds that failure) and `EHOSTUNREACH`. Networking
PR 6 rewrites `connect()`, so that's the place.

_Against:_ a loop that retries everything until a deadline works, and it's what the
approved recipe does.

### 5. Our own tools' options are in the public types

`BuildOptions.onStep`, `whole` and `executor`, `BuildResult.built`, `Artifact.source`
and `VirtioTransport.attach()` say "for the command line", "for tests" or "for the machine".
`ChildProcess`, `FsFile` and `Package` have constructors that need values nobody can
make. `NodeFS` and `BrowserFS` show 20 methods that only the device calls, over `Node`
and `Handle` types that aren't exported. In all, 30 types appear in signatures without
being exported.

```ts
// before
export class NodeFS implements FS<Node, Handle> { … }
// after: like diskStore() and diskScratch() beside it
export function nodeFileSystem(directory: string, options?: NodeFSOptions): FS<object, object>;
```

For the rest: an internal function that takes the extra options, which the command
line imports by path, and interfaces instead of classes. After the release, removing
any of them breaks someone.

_Against:_ classes give `instanceof`, and #549 approved `NodeFS`. If only one part is
done, take the build options out.

### 6. A vsock connection isn't like a TCP one

`TcpConnection` has `readable` and `writable`. `VsockConnection` has `read()`,
`readExactly()` and `write()`, where an empty chunk means the end. Everything else that
waits takes a `signal`, and `vsock.connect()` takes `timeoutMs`.

```js
// before
const connection = await agent.vsock.connect(5000, { timeoutMs: 1000 });
for (let data; (data = await connection.read()).length;) await sink.write(data);
// after
const connection = await agent.vsock.connect(5000, { signal: AbortSignal.timeout(1000) });
await connection.readable.pipeTo(sink);
```

_Against:_ the agent's protocol runs over these methods, and streams may cost time per
message. The agent could keep them inside. Few users will need vsock at all.

### 7. Sharing a directory that doesn't exist ends the process

`new NodeFS("./missing")` returns, and then Node.js stops with an unhandled
rejection, before any `try` around the mount can see it. It's a bug more than an API
question. #549 looked the directory up in the constructor and threw there.

```js
// before: the process ends
// after:
new NodeFS("./missing"); // throws: ENOENT: no such file or directory, realpath './missing'
```

_Against:_ a constructor that does I/O blocks for a moment. It's one call, once.

### 8. The types need the `dom` library

A Node.js project with `lib: ["es2024"]` and without `skipLibCheck` gets six errors
from our `.d.ts` files, for `WebAssembly` and `Transferable`.

```json
// before: the reader finds this out
{ "compilerOptions": { "lib": ["es2024", "dom"] } }
```

After: our `.d.ts` files use only what Node.js's types also have (`Machine.memory`
becomes a type of our own, and `Endpoint` doesn't name `Transferable`), and a test
compiles the packed package without `dom`.

_Against:_ `tsc --init` turns `skipLibCheck` on, which hides it.

### 9. `pkgs.lib` shows the bootstrap

`seed`, `seeds`, `shell` and `BUILD_ENV` are how the first compiler gets into a build.
`stdenv()` is what package authors should use. They're there because the module
re-exports whole files.

```js
// before
pkgs.lib.seeds.busybox;
// after: not exported. Our own recipes import ./lib/seed.ts
```

_Against:_ `exec()` needs a `root`, and the seed's BusyBox is the fastest one there is: I
used it in my own test programs, because building BusyBox takes minutes. If #692's
image can be that root, nobody needs the seed.

### 10. Small names

Each is a rename, so it's now or never.

| Before                       | After                               | Why                                                                                 |
| ---------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| `fetch()` in `lowland/build` | `download()`                        | It hides the global `fetch` in the same file                                        |
| `CommandFailure`             | `CommandError`                      | The other errors all end in `Error`                                                 |
| `console.resize(80, 24)`     | `resize({ columns: 80, rows: 24 })` | The approved `ChildProcess.resize()` takes an object, and nobody can mix up the two |
| `VsockListener.finished`     | `closed`                            | `VirtioTransport` says `closed` for the same thing                                  |

_Against:_ Nix calls it `fetchurl`, and recipes with `import { fetch }` read well. I feel least sure
about that one.

### Looked at and left out

- **Ten lines to boot.** Every program repeats `mkdir`, `mount`, `mount`, `enterRoot`. A helper
  would have to choose between a read-only root, an overlay and ext4. The README's
  snippet is the better answer until #692 is in and we see what people write.
- **A silent first build.** Without `onProgress`, `build()` says nothing for minutes. A library
  shouldn't print, and the command line does show progress.
- **`build()` without a store** fails with "Cannot read properties of undefined". TypeScript
  catches it.
- **`cpus` has no default.** `cpus: 0` or none at all boots one CPU. I expected an error or a hang.

## Approved, and not on its way

These are in #549 and in no open PR or plan that I found:

- `guest.spawn()` with `stdio` and `terminal`, `ChildProcess.resize()`, `RunOptions.input`,
  `exitCode()`
- `serial` for disks
- `fileStorage()`, `blobStorage()`, `memoryStorage()` and `opfsStorage()`
- `buildImage()`, `lowland run`, `lowland image`
- importing from `lowland` itself

Runtime PR 4 may bring the storage ones. The first item blocks the most recipes.

## Trying it as a stranger

Five programs against the packed package in an empty project. "Source" is where I had
to read ours.

1. **Boot and run a command.** Not possible today with npm alone. The compiler seed
   is meant to come from a release that isn't there yet, and the error is a bare 404. With
   the seed given by hand, BusyBox is compiled from source first; I stopped it after eight
   minutes on a busy machine. #692 fixes this. _Source:_ to find out which directories a root needs
   before `enterRoot()`.
2. **Share a folder.** Worked. The mount point has to exist in a read-only root, so
   use `/tmp`. The recipe says so now.
3. **A server in the guest, shown in a web page.** Worked in Chromium: a service worker
   passes requests to the page, and the page to the guest. It took a retry loop (problem
   4), and `createNetwork()` wants `connectTcp` and `resolveDns` even when the guest may reach
   nothing. _Source:_ to learn that. Networking PR 6 fixes it.
4. **A virtio device.** Worked: a source of randomness that always says 4. _Source:_ the
   kernel's config, to learn that it has six virtio drivers. The comment says so now.
5. **Compile a C program.** It compiled GNU make first, because every package's
   tools include it. On a busy machine with two cores, make took 22 minutes and my
   program 13 seconds. A store that already has make would skip that. _Source:_ to learn why
   make was being built at all.

## Reference docs: TypeDoc, not pages by hand

One source of truth: the comments in the code. [TypeDoc](https://typedoc.org) with its
Markdown plugin reads the `.d.ts` files that npm gets and writes a page for each import.

|                   | TypeDoc                               | #549's own generator        | By hand     |
| ----------------- | ------------------------------------- | --------------------------- | ----------- |
| Our code          | 67 lines of theme, 66 of settings     | 468 lines, and a check      | none        |
| Depends on        | TypeScript 6, in a package of its own | TypeScript 7's unstable API | us          |
| A missing comment | fails the check                       | prints the bare name        | not noticed |
| A broken link     | fails the check                       | fails the check             | not noticed |

Its first run gave 96 warnings: exports and methods without a comment, and two links to nothing.
Reading the pages found three comments that were wrong. Hand-written pages would have
had all of that too, and nothing to say so.

What it costs: TypeDoc doesn't support TypeScript 7 yet, so `docs` has TypeScript 6 beside
it. The pages are long, about 6,300 lines for 220 exports.

The pages aren't committed. Every open API PR would have to regenerate them, and two such
PRs would always conflict. Readers on GitHub don't see them until the site shows them, which
is the next step I'd take: the site can run the same command.

## Recipes

[#719](https://github.com/tombl/distro/pull/719). Each snippet is copied from its page into a file and run by a
Node test. Another test fails if a page has code that no test runs, unless it says why.

Now: files (copy, download, share, disk over HTTP), programs (run, options, stream,
stop), devices (a filesystem, a virtio device), and everything in the package's README and
`docs/packages.md` that doesn't need a compiler.

Waiting, from #549:

| Recipe                                                                                                        | Waits for                                                                          |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Get started in Node.js                                                                                        | #692                                                                               |
| Run untrusted code with a deadline                                                                            | #692 and `runtime/machine-values-3`                                                |
| Shut down and see why; restart on reboot; see why a boot fails                                                | `runtime/machine-values-3` (no PR yet)                                             |
| Reach the web; fetch from a guest server; allow one host; connect machines, tabs and computers; several cards | networking PR 6, which follows #709 and #716                                       |
| Reach the internet from Node.js; install a package with `apk`                                                 | networking PR 7                                                                    |
| Give a program input; log to a file; send an archive; a shell in xterm.js                                     | the approved `spawn()` options. No PR                                              |
| Keep data in Node.js or in a browser; boot a downloaded disk; boot your image; boot without the agent         | the storage functions. No PR                                                       |
| Get started from the command line; build an image; share a package                                            | `lowland run` and `lowland image`. No PR                                           |
| Vite; a web page without a bundler                                                                            | #692 for a disk, and a test in a browser. Both worked when I tried them by hand    |
| Compile a program                                                                                             | nothing. It works, but a test needs the seed, so it belongs with the package tests |
| Compile with the SDK; start from the template                                                                 | not looked at: they use Nix, not the library                                       |

`docs/javascript-first.md` describes plugins and packages that no longer exist. I'd remove it, and
left that to you.

## Integrations worth a page

In this order:

1. **A service worker.** It's the only way to show a guest's web server in a page, and the 40
   lines it takes aren't guessable. Mine works. Waits for networking PR 6.
2. **Vite.** Most people who try this in a browser will use it, and without two headers
   nothing boots. It works today: I tried Vite 8.4, both the dev server and a build, in Chromium.
   Its page needs no settings but the headers.
3. **xterm.js.** A terminal is the first thing people want to see. Resizing and slow drawing are easy to
   get wrong. Waits for `terminal`.
4. **A Node.js HTTP server.** `http.createServer()` in front of a guest gives previews or a
   sandbox per user. It joins `fetchToHttp()` to something everyone knows. Waits for
   networking PR 6.
5. **Playwright.** A test that boots its own server in a machine starts clean each time. `apps/bridge-site`
   already has tests like that. Waits for networking PR 6.

I'd stop at five. Not worth one: React and other frameworks (nothing is special about them), and editors (`guest.fs`
is all there is to show).
