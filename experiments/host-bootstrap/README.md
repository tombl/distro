# Building the first Lowland tools on Linux

**Keep the machine as the default. Add opt-in execution tags for bootstrap and use Bubblewrap on a controlled x86-64 Linux builder.** It works well enough to justify the next experiment, a native build of the fork and its C++ runtimes. Keep shipping pinned seeds to everyone, including Mac and browser clients. Keep Nix as the reference until an independent build can boot, compile C and C++, and rebuild the package set.

**Stock Alpine Clang got all the way to a working shell.** Most of the remaining work is in the recipes, toolchain, artifact sizes and publication. Executor selection is small. A previous seed building its successor is attractive for routine updates if the guest LLVM experiment succeeds. A Linux path also works when there is no usable previous seed, when changing the ABI breaks the old compiler, or when rebuilding the kernel. Both paths still trust some initial binaries.

## What ran

Two fresh stores produced the same BusyBox tree and byte-identical agent archives. I used six CPUs via affinity, a 600% quota and a 7,500 MiB user scope with swap disabled, one build step at a time. The repeat run peaked at 1.13 GiB in that scope. All 64 build and CI tests passed, along with the package, web and prototype type checks. These are repeat-run step times including root materialization and capture, excluding downloads and initial store import.

| Step | Runs on | Time | Result |
| --- | --- | ---: | --- |
| Kernel UAPI | Linux | 8.8 s | wasm headers from the pinned Linux commit, with native HOSTCC |
| musl | Linux | 21.2 s | headers, startup objects and static libc.a with 1,353 members |
| compiler-rt | Linux | 5.5 s | 148 objects from the fork's generic, quad-precision and wasm builtins |
| BusyBox | Linux | 43.0 s | 1,250,777-byte executable and installed applet links |
| Guest agent | Linux | 3.4 s | 89,272-byte newc archive with /init |
| Shell check | Lowland | 1.8 s | uname reported wasm and a shell pipeline wrote LOWLAND to /out |

**Four host steps** reach BusyBox. A fifth builds the agent. The shell check consumes BusyBox directly in the same graph. The kernel and agent are machine assets loaded outside that graph today. I first tested with existing Nix-built assets, then booted the new agent with the existing Nix-built kernel. No guest LLVM build. The generated agent ABI check, full applet tests, kernel build, native fork build, guest compiler, C++ runtimes, Rust and release images remain untested here.

The root came from 63 Alpine 3.24 x86-64 APKs (239 MiB compressed), including Clang and LLD 22.1.3, GNU make and the native GCC support files. The preparation script checks whole-file SHA-256 pins before extracting payloads, skips maintainer scripts and makes BusyBox links. This is a convenient binary starting point. The initial pins came from HTTPS downloads without independent signature verification. Mirror the bytes, verify provenance when repinning and trim the closure. A moving Alpine repository can drop older revisions. Linux archive download returned HTTP 429, so preparation exports the needed files from existing Linux and LLVM checkouts at the bootstrap commits.

Alpine Clang rejects the exact Linux triple. The musl fork already uses bare wasm32. The small C driver in `wasm-clang` approximates the Linux ABI with explicit headers, macros, startup object, atomics, bulk memory, exception and setjmp lowering, imported shared memory, exported table and table base 3. BusyBox uses native Clang for its generators. I reused its JS configuration and pinned source, without the guest recipe's two patches. The first link with Alpine WASI builtins lacked `__c_longjmp`. A standalone tag confirmed the diagnosis. The final build uses the fork's builtins including its assembly tags, with no WASI package. BusyBox imports memory and three Linux functions, with no WASI imports. This demonstrates a Linux process. General triple support and C++ compatibility remain open.

## Execution and cache design

```ts
const requires = ["linux", "x86_64", "lowland-overlay/v1"];
const tools = exec({ requires, root: alpineWithInputs, argv: ["/build"] });
const check = exec({ root: tools, argv: ["/bin/sh", "-ec", "uname -m >/out"] });
await build(check, { store, executors: [hostExecutor] });
// A reader with the same portable graph needs only the store.
await build(tools, { store: httpStore(cacheURL) });
```

* Tags describe **where the command runs**. The target belongs in its compiler, flags and sysroot. A root may contain several architectures, or only data. Keep the selection on exec and put the tags in a bootstrap helper. Both new options are internal. Leave ordinary package extension and the public declarations alone.
* Absent or empty requirements keep the exact existing key, including the default `lowland.machine/2;cpus=4` identity. The singular internal executor override still works for tests and CI. A native executor never gets untagged work.
* For a tagged step the identity slot becomes a sorted, deduplicated array of required tags, distinct in JSON from any old string. The other inputs stay unchanged. The environment version is itself a required tag. Look up the store first. On a miss take the first executor advertising every tag. A mismatch names the step and required set. Do not retry a failed command on another executor.
* All matches must be equivalent for that step. A bare `linux` requirement would be far too weak. The prototype relies on recipe authors to use the full set. A tag match is a scheduling decision. Register the Linux executor only for trusted bootstrap graphs. Version the observable sandbox policy (mounts, environment, CPU assumptions and capture). Bump it for relevant changes. Keep tool bytes in the root hash and incidental builder names, extra capabilities, Bubblewrap patch versions and kernel releases out of the key. Record exact versions in logs. Require a different tag for any observable difference a recipe depends on.
* This contract needs enforcement before sharing host writes. CPU detection, `-march=native`, uname, /proc, clocks, randomness, umask and parallelism can leak through. Use fixed settings and explicit configure answers. Compare results across builders before treating them as interchangeable. The two builds here used one machine. Object hashes check bytes, while a ref's mapping from action to result still depends on a trusted publisher.

**Substitution works without a Linux executor.** The engine still realizes the input root before looking up an action. Leaving Node-only host paths there would fail on a browser. The driver imports them once and passes a Merkle hash to the portable graph, which reopens them with `prebuilt`. A read-only loopback HTTP test hit all four actions and read the packed binary. A browser bundle in a JS context with Web APIs and no Node process did the same and validated the wasm, reading 1,307,195 bytes of successful response bodies. No physical Mac or browser was tested.

I also ran the repository's CI export locally. Its four result refs and output closures alone failed to reopen the input tree. CI tracks result records (LWR1), skipping location records (LWL1). Adding the one missing input location ref and ten requested metadata objects (8,177 bytes) was sufficient for this read-only replay. Publish and retain that metadata with the graph, or give ordinary consumers just the final pinned seed image. For rebuilding a miss the builder also needs the real inputs. A cache hit can still fail later if a pack is missing.

**Remote later.** An adapter can implement the same tagged `run(step, context)`. The step carries requirements, argv, env, cwd and a built root. Keep the live store, tree reader, cancellation signal, log callback and ingest function local. Send a description and root hash, transfer missing tree, pack and file objects, stream logs and cancellation, then verify and ingest the returned bytes. Scratch IDs need worker-local rules. The debug shell expects a live Guest. The prototype rejects shells and scratch mounts. CI's shared executor would also need one concurrency limit across both kinds. There is no remote runner here.

## Sandbox and portability

Node orchestrates both executors in-process. Linux commands run in a Bubblewrap child. Linux [requires a single-threaded caller for unshare(CLONE_NEWUSER)](https://man7.org/linux/man-pages/man2/unshare.2.html). FFI in Node does not solve that. I tried util-linux unshare with root mapping, mount, network and PID namespaces. A tiny single-threaded launcher would still have to set up the overlay, pivot root, close inherited descriptors, drop privileges and manage PID 1 and cancellation. Bubblewrap 0.13.1 covered the needed operations. Write a helper only for a demonstrated gap.

* Both temporary and disk overlays worked. The disk upper survives teardown so Node can capture a newly created /out. The lower is a private copy from the store. A private /tmp and /run, fresh proc and dev, isolated PID, user, network, IPC and hostname namespaces, cleared environment, no effective capabilities and disabled nested user namespaces worked here. Only loopback was visible. Tests checked cancellation, failure, isolation across runs, file, directory and symlink results and FIFO rejection.
* The prototype copies a whole root per miss and rejects existing /out. It duplicates a small part of capture with lstat and the same 512 MiB and 100,000-entry budgets, packing directories through the existing EROFS ingest path. It lacks hardened extraction, quotas for temporary files and a security review. Use trusted recipes only. [Bubblewrap leaves the policy to the caller](https://github.com/containers/bubblewrap). The Linux kernel is shared. [Cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) adds accounting, resource and PID limits, OOM handling and group-wide cancellation. A cgroup namespace alone sets no limits and provides no filesystem or network isolation.
* A nested test with user namespaces disabled failed before execution with ENOSPC. This simulated a restriction locally. [Ubuntu 24.04](https://documentation.ubuntu.com/release-notes/24.04/) can allow namespace creation but deny capabilities needed afterward. Its [0.9 package](https://packages.ubuntu.com/noble/admin/bubblewrap) predates [Bubblewrap 0.11 overlay support](https://github.com/containers/bubblewrap/blob/main/NEWS.md). GitHub [lists ubuntu-latest as 26.04](https://github.com/actions/runner-images). A [runner report](https://github.com/actions/runner-images/issues/14748) describes simple bwrap launches working while AppArmor denied operations inside. I did not run hosted CI. Probe the full overlay, process and capture path on the actual filesystem and runner image before advertising support. If unavailable, use cache hits and fail clearly on misses. Never weaken host policy or run unsandboxed.
* macOS, browsers, ARM hosts and restricted Linux environments can consume the results. They lose local cold bootstrap with this Linux implementation. A Linux VM or builder can fill the cache. Existing guest recipes remain portable.

## How much bootstrap is left?

Estimate **six host steps for the C/C++ seed, eight with kernel and agent** if the stages below are grouped as shown. Fetching and unpacking inputs, tree composition and image serialization are outside that count. Splitting the runtime, ABI checks or packaging adds steps.

1. Alpine Clang builds the native fork, LLD, archive tools and matching TableGen programs with native and WebAssembly backends. Add pinned CMake, Ninja, Python and development inputs. The existing full native Nix output is about 2.5 GB serialized. Select only needed tools or change capture before attempting that install.
2. Generate wasm Linux UAPI headers with native tools. Keep this separate from a kernel-only update.
3. Build static musl and CRT, then layer its headers over UAPI.
4. Cross-build compiler-rt, libunwind, libc++abi and libc++ against that sysroot. Use static CMake probes and native generators. Install the runtime search paths.
5. Cross-build the guest Clang, LLD and llvm-ar with the fork, native TableGen, wasm port patch, thread-atexit shim and guest driver config. Assemble the resource directory and sysroot under /usr. Today's JS clang recipe selects files from the seed.
6. Cross-build BusyBox with separate HOSTCC and CC. Combine the installed trees and make a deterministic seed. The JS package defaults currently assume a working guest shell, compiler and make, even for unpacking.
7. Build the kernel separately with Kbuild, native host tools, wasm compiler, WABT, pinned version metadata and initramfs handling. It can run alongside the userspace dependency chain.
8. Cross-link the guest agent, check generated ABI assertions and package /init. The machine assets must be ready before the first guest runs.

Rust adds roughly **six to nine more host stages** at this granularity. Pin a compatible stage0, build patched native rustc with the fork, build target std, supply guest LLVM libraries and a native llvm-config adapter, port OpenSSL and crate fixes, cross-build rustc and Cargo, and package the matching sysroot. Native build scripts and macros still run on Linux. This is a separate project.

A planning estimate for one engineer is 1–2 weeks for the executor, input handling and cache publication, 3–6 more for a validated C/C++ seed plus kernel and agent, and another 1–3 months for Rust and release parity. These are judgments from the current recipes. Large artifacts, compiler compatibility and reproducibility dominate the uncertainty. All of bootstrap's Nix could eventually go. Its source pins, patches, cross wrappers, ABI tests, seed packaging and release checks still need owners. Retiring Nix elsewhere is separate.

## Prior art and decisions

[Nix system](https://nix.dev/manual/nix/stable/language/derivations.html) and [requiredSystemFeatures](https://nix.dev/manual/nix/stable/language/advanced-attributes.html) separate builder compatibility from extra needs. Keep that distinction without growing two vocabularies. [Bazel](https://bazel.build/extending/toolchains) separates execution and target constraints and resolves compatible platforms in order. Its toolchain registration and precedence rules would add a lot here. [CI runner labels](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/use-in-a-workflow) give the simplest all-of match. A mutable label alone says little about whether two outputs are interchangeable.

**The diff excluding this report** is 598 additions and 5 deletions in 11 files. The build core accounts for 27 additions and 4 deletions. The other changes are the experiment, tests and sharing the BusyBox config.

**Questions for Tom**

* Is a pinned Alpine binary base plus a separate Rust stage0 acceptable as the starting trust boundary?
* Should releases require a from-source Linux build every time, or keep that path for recovery and periodic independent checks if guest self-hosting works?
* Which controlled Linux builder should be allowed to publish bootstrap results, and should a second builder have to reproduce them first?

## Repeating the experiment

Use a fresh local directory on an overlay-capable filesystem. Put Node 26, GNU tar, curl, git and non-setuid Bubblewrap with overlay support on PATH. Set LINUX and LLVM to local checkouts containing the pinned commits if the default paths differ. From the repository root, run within a suitable resource scope, as here.

```sh
work=$(mktemp -d)
exp=experiments/host-bootstrap
systemd-run --user --scope -p MemoryMax=7500M -p MemorySwapMax=0 -p CPUQuota=600% \
  taskset -c 0-5 bash -ec '
    "$1/alpine.sh" "$2"
    node "$1/run.ts" "$2" agent
    node "$1/run.ts" "$2"
    node "$1/check.ts" "$2"
  ' bash "$exp" "$work"
```

The optional `node "$exp/run.ts" "$work" guest` runs the shell graph with the checkout's machine assets. For the fresh-agent check I supplied the new `$work/agent.cpio` and the existing matching kernel at the normal asset paths in an otherwise empty assets directory. Use a fresh guest cache when changing the machine assets. The scripts leave the scratch store under `$work`.
