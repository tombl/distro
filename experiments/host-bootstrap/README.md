# Bootstrapping LLVM 23 with Alpine and Bubblewrap

**Use Alpine for a cold Linux bootstrap. Keep a published seed as the interface for ordinary builds.** Four Linux steps produce a native cross compiler and a C++ sysroot that can throw, unwind and catch in Lowland. Keep the bootstrap isolated from package recipes. Keep Nix as a reference until independent builders reproduce the seed, the toolchain can rebuild the package set, and the kernel, agent and Rust paths have their own checks.

## What ran

I used the tip of wasm-linux-23 at the start of the experiment, 847ef69908377bbe25d4728ecbab5e4d5c90a417 (23.1.8), with the matching musl 1b8ad51e149e7ea54752bce22ce234ccc1d2f4a5. The Linux UAPI source is dd1e8df303618b65022411c313bd68305cd54dc5. The checked-out build code ran under Node 26.15. Bubblewrap 0.13.1 ran the host commands with no network, a private overlay, fresh /tmp, /proc and /dev, and an explicit environment. I used up to ten logical CPUs and an 11,200 MiB cgroup cap with no swap for the job. Heavy jobs ran one at a time.

The first proof used an unoptimized native Clang to minimize time to a working compiler. Successful step times include root setup, capture and cleanup. Downloads happen before the step. The shared host's load varied substantially.

| Operation | Wall time | Result |
| --- | ---: | --- |
| Resolve and verify the initial Alpine lock | 94.0 s | 78 APKs. Later added GNU patch just for the guest compiler |
| Fetch and construct the Alpine root from a cold store | 81.6 s | 305,903,667 compressed bytes, 875,524,696 file bytes, 11,057 entries |
| Native C++ check | 7.6 s | Alpine Clang 22.1.3 and LLD compiled and ran hello |
| Linux UAPI | 10.8 s | wasm headers |
| Native LLVM 23, WebAssembly backend | 21 min 26 s | x86-64 Clang, LLD, llvm-ar, TableGen tools, resource headers |
| musl | 47.5 s | 1,353 libc.a members, headers and CRT |
| compiler-rt, libunwind, libc++abi and libc++ | 4 min 1 s | One CMake runtimes build, 15,262,002 file bytes |
| Cross-compile the C++ test | 12.9 s | 271,055-byte Linux wasm executable |
| Run in Lowland | 1.55 s | `caught runtime_error; destructors=1` |

The program throws a std::runtime_error across a function boundary. It checks the caught type, message and exactly one destructor during unwinding before writing /out. A fresh process replayed all six actions offline without a Linux executor. Both the Linux kernel and guest agent used to boot this test came from the existing bootstrap. The cross compiler builds for WebAssembly only. Alpine still supplies the compiler for native generators.

The first configure attempt used GNU ld for an early probe and rejected an LLD option. The second showed that LLVM 23 needs the libc tree for common utilities even when building no LLVM libc. Both failed before compilation. The recipe now picks LLD for those probes and includes libc. The source archive omits large test directories. The driver selects the Linux ABI, atomics, bulk memory, shared imported memory, exported table, table base 3 and libc++. At this revision the recipes still pass the exception and setjmp backend flags and the memory and stack limits. Remove those when pinning the updated driver. No new compiler wrapper or driver patch is required. The older wasm-clang file is used only by the original Alpine 22 BusyBox comparison.

## Alpine inputs

The normal build needs no apk executable, package database, maintainer script, host tar or step to unpack the APKs. The only additional change under the build core here lets a lazy derive callback consume binary bytes. The experimental implementation uses Node's built-in zlib and a JavaScript tar reader. It turns each payload into a deterministic EROFS pack and uses the existing image reader. No signature or control entries enter the tree.

```ts
const packages = union(...pins.map(p => apk(fetch(p.url, p.hash))));
const root = merge(busyboxLinks, packages);
```

Use union for the package payloads. It rejects incompatible entries and accepts identical ones. An unconditional merge would silently let lock order decide the winner. The selected closure had no incompatible payloads. BusyBox paths come from its packaged list. Real commands intentionally override those links. An extra signed package supplies only the patch executable for the guest LLVM port.

The maintenance script resolves the named roots, providers and dependencies from the signed Alpine 3.24 main x86_64 index. It checks the signature on the exact compressed index member with the checked-in public key, compares the control member to the index's Q1 digest, checks the data member against the SHA-256 in .PKGINFO, then records a whole-file SHA-256. The trust anchor was downloaded from [Alpine](https://alpinelinux.org/keys/alpine-devel@lists.alpinelinux.org-6165ee59.rsa.pub) over HTTPS. Independently confirm it before production. This is Alpine v2's existing RSA/SHA-1 chain plus pinned SHA-256 bytes. There is no freshness or rollback check. Mirror the exact bytes because revisions disappear. The resolver only handles this snapshot's version forms and providers. It deliberately fails on unsupported conflicts and ambiguous choices.

The reader handles concatenated gzip members, CRCs, tar checksums, PAX paths, regular files, directories, symlinks and earlier hard-link targets. Hard links become independent files in the Merkle tree. Ownership and times normalize. It does not install xattrs, run scripts or implement general APK semantics. Tests covered skipped scripts, hard links, symlinks, path escapes, conflicting contents and corrupt gzip trailers. Recompressing the signed index and separately replacing an APK payload both made the lock generator fail.

The main cost is repeated decompression, repacking and indexing. Realize the root once and reopen it by hash with prebuilt. For a production primitive, cache the unpacked result by APK digest plus decoder version, bound aggregate decompression and memory, and stream the output. Keep Node-specific work out of browser graph construction.

## Publication and execution tags

The separate tags PR is based directly on #539. Missing or empty requirements preserve untagged keys. For tagged steps the normalized requirements replace the executor identity in the key. A cache miss selects the first executor providing every tag. All matches must agree on the observable environment and be interchangeable. The sandbox contract version is a required tag. Keep the kernel release out of the key and test across builders for real differences. The PR covers mixed concurrency, cancellation and cleanup, first match, old keys, missing records, recovery from another store and HTTP hits with no matching executor.

The publishing code is absent on #539. On the experiment's base CI records action results (LWR1) but skips tree locations (LWL1). A portable graph using prebuilt also needs the location records and input metadata retained by garbage collection. A client still realizes the input root before looking up a step. A Node script referring to local archives will not work in a browser just because its steps hit. Publish the final pinned seed, or ship a portable graph and its input closure. The offline replay here used a complete local store and local sources. The earlier HTTP experiment is recorded on the parent bookmark local/host-bootstrap.

## How far the guest compiler got

The fifth Linux step cross-compiles the guest tools. It applied the existing LLVM 23 port patch, configured with the new native TableGen binaries, and built 83 wasm objects recorded in the Ninja log (51 Clang, 32 LLVM). I checked all 83 wasm headers and saved SHA-256s. The count excludes two CMake compiler probes. Those are object files, not the number of scheduled commands. The interrupted build reached 591 of 2,971 commands after 8 min 10 s, including generated headers.

I stopped when shared load approached 40. An attempt to optimize the native compiler at lower priority also hit prolonged contention, and I stopped it after about 9 min 32 s. The recipe kept here uses the successful unoptimized compiler. These times measure this host under contention and do not support a guest versus host speed comparison.

I copied the completed Clang driver Types.cpp.o, LLVM libLLVMDemangle.a and generated LLVM Config headers out of the interrupted build directory. A separate Linux step linked the actual outputs with a small program using the upstream headers. That took 60.1 s with a two-core cap and reduced priority. Lowland ran the 786,242-byte result in 5.4 s and returned `c++ foo(int)`. It called Clang's getTypeName and LLVM's demangler. Both this graph and the exception graph replayed offline.

The full guest compiler, guest linker and guest llvm-ar were not linked in this experiment. I did not run the guest compiler or compare a completed object set with the seed. The exception test compiled on Linux and ran in Lowland. The other thread's guest build is a separate result. The new shortcut that requests just the two components from a clean Ninja graph has not been run. The saved-object test above is the measured one.

## Limits, risks and decisions

**Keep the existing 512 MiB and 100,000-entry defaults for this path.** The 3.9 GiB native build directory yielded just 190,643,952 bytes in 317 entries, a 191,365,120-byte EROFS pack. The largest individual binary was Clang at 112,412,216 bytes. The Alpine root exceeds the byte budget, but it is a composition of inputs and never a single captured /out. A full SDK or Rust stage may need more. Split its outputs first. If necessary support an explicit per-step budget under a builder cap, with streaming capture and a separate scratch quota. There is no measurement here that justifies raising the global limits.

1. **Highest risk for C++** is a complete, reproducible cross toolchain. Pin the driver defaults and the same source, patches, flags, paths and generated headers as the reference. Complete the guest link on an idle builder and compare object hashes keyed by relative path before comparing linked tools. Compile and run the exception test entirely inside Lowland. A matching version string alone is insufficient.
2. **Highest remaining bootstrap risk** is Rust. Isolate stage0, native build scripts and macros, the patched LLVM interface, target std, rustc and Cargo. Check host tools separately from the guest sysroot.
3. Build and boot the kernel and agent independently. Assemble BusyBox and the SDK with explicit file conflicts, check the boot and rebuild the package set. The original BusyBox experiment used different compiler inputs and was not repeated here.
4. Publish a seed with a trusted provenance record and stable mirrors, test substitution on a machine with no Linux executor and compare clean rebuilds on separate hosts. Retain the existing route until this works. No production signing, CI publication, sandbox hardening, cross-host reproducibility or macOS or browser testing was done here.

Decisions for Tom are whether to ship only final seed images or also the intermediate input closures, which Alpine key and mirror policy to trust, and whether the cold path needs bit identity with the reference or functional equivalence plus a documented diff.

## Repeating it

Use an x86-64 Linux builder with unprivileged namespaces, Bubblewrap overlay support, Node 26, git and gzip. Set LINUX and LLVM to existing local checkouts containing the pinned revisions if the defaults differ. Supply the matching Lowland kernel and agent at the usual asset paths for guest commands. Use a fresh local directory and suitable resource limits. The automatic build does not resolve an index. Only run lock.ts when deliberately updating the lock.

```sh
work=$(mktemp -d)
exp=experiments/host-bootstrap
bash "$exp/sources.sh" "$work"
node "$exp/root.ts" "$work"
node "$exp/toolchain.ts" "$work" smoke
node "$exp/toolchain.ts" "$work" smoke --cached
```

Other targets are preflight, headers, native, musl, runtimes, probe, parts, partial, guest, usr, guestcc and guestsmoke. The last three require the complete guest toolchain. To use the measured partial path, place Types.cpp.o, libLLVMDemangle.a and the generated Config directory in `$work/parts/` and use `partial --saved-parts`. The earlier run.ts and check.ts comparison requires the optional second argument busybox to sources.sh. Tests for the reader run with `node --test experiments/host-bootstrap/apk.test.ts`.

## Verification and scope

The tags PR changes four files (+148, −4) and passed 56 local build tests plus package, web and test type checks. It was marked ready with 174 passing checks, two skipped and none pending or failed. It contains no Linux executor or Alpine recipe.

The separate local experiment changes 23 files relative to local/host-bootstrap, including this report, the key, the lock and the existing LLVM 23 port patch from the toolchain stack. Four lines changed outside this directory, all for the internal binary callback, including the CI download scanner. There is no publication fix. All 67 build, CI and archive tests passed locally, along with experiment, package, web and test type checks. A warm rebuild of the Alpine root from cached packages took 17.8 s under a two-core limit and reproduced tree 3a32dd6426d276c2e82dd7eae9d900376bfd1fe1e042dea6c0906273cb857c1d.
