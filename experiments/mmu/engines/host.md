# Stock browser memory contracts for Lowland

Checked 21 December 2026. **Use a shared, incrementally grown RAM and keep the guest fault path explicit.** Stock Chrome, Firefox and Safari expose zero-initialized bytes, atomic communication and growth. They expose no contract for sparse physical backing, remapping one frame at multiple offsets, trapping on interior holes, or resuming an instruction after a bounds trap. Engine signal handlers and host OS demand paging serve different purposes.

## What the browser provides

| Need | Portable contract | Implication |
|---|---|---|
| Allocate or extend RAM | [Allocation](https://webassembly.github.io/spec/core/exec/modules.html#alloc-mem) and [growth](https://webassembly.github.io/spec/core/exec/modules.html#grow-mem) give zero bytes before application writes or segment initialization. The size is a linear prefix. [Wasm growth](https://webassembly.github.io/spec/core/exec/instructions.html#exec-memory-grow) may fail with −1 below the declared cap. [JS growth](https://webassembly.github.io/spec/js-api/index.html#dom-memory-grow) can throw. | Treat maximum as an upper bound. Handle failure. Distinguish a fresh suffix from a recycled frame, which still needs explicit sanitization. |
| Share RAM | [Shared memory and atomics ship in all three engines](https://webassembly.org/features.json). Specify a maximum with shared memory. In a web deployment use a secure, [cross-origin isolated](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer#security_requirements) context and dedicated workers within one agent cluster. [Old fixed-size shared views](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow#detachment_upon_growing) retain their old length and continue to alias the prefix. | Refresh JS views after growth. Keep growth under kernel ownership, including any JS APIs that could grow the buffer. A shared buffer enables communication across workers. |
| Block or wake | [Wasm wait32/wait64 and notify](https://github.com/WebAssembly/threads/blob/main/proposals/threads/Overview.md#wait-and-notify-operators) interoperate with JS Atomics on the same backing at the same byte offset. The waits compare an aligned word, then wait if equal. Results are 0 for wake, 1 for mismatch and 2 for timeout. Wasm timeout units are ns, JS uses ms. Wait requires shared memory and a blocking-capable agent. Notify uses a four-byte-aligned address. | Block in workers. Translate before waiting and preserve the identity and lifetime of the synchronization object. A Linux futex key must distinguish private address spaces and shared objects. Reusing a physical offset while an old waiter remains can wake an unrelated waiter. A pending bit alone cannot wake a blocked worker. |
| Protect or fault | The [load rules](https://webassembly.github.io/spec/core/exec/instructions.html#exec-load-num) and [trap model](https://webassembly.github.io/spec/core/intro/overview.html#trap) terminate the invocation on an out-of-bounds access. Wasm exception handlers cannot intercept that trap. A JS caller can catch a RuntimeError after unwinding. | Check access rights and handle recoverable faults before the memory operation. JS cannot repair a mapping and resume a trapped load in place. A poison displacement is useful only where aborting is acceptable. |
| Provide aliases | The [Memory API](https://webassembly.github.io/spec/js-api/index.html#memories) has no per-range bind, unbind, protect or reclaim operations. A JS view's byte offset changes its origin. All views retain the same underlying byte ordering. | Importing the same memory twice aliases equal offsets. It cannot make offsets A and B refer to the same backing page. Distinct memories cannot compose a page map for one ordinary load. Keep Linux PTEs authoritative and make both VAs translate to the same frame. |

## Zeroing, commitment and residency

Reserving addresses prevents collisions. Committing a range makes it usable and may consume an OS budget. Residency describes the pages currently backed by RAM. [Windows charges commitment before first access](https://learn.microsoft.com/en-us/windows/win32/api/memoryapi/nf-memoryapi-virtualalloc). [Linux anonymous memory](https://docs.kernel.org/admin-guide/mm/concepts.html#anonymous-memory) can initially satisfy reads through a shared zero page and allocate private backing on write. Neither policy is a WebAssembly guarantee. Ordinary demand-zero page faults are resolved by the host OS without calling guest Linux.

These are observations from pinned source snapshots. They describe possible implementation costs. Installed browser builds and devices can differ.

* **Chrome / V8.** The [backing store](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/objects/backing-store.cc#L368-L399) reserves inaccessible address space and enables the initial prefix. [Shared growth](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/objects/backing-store.cc#L554-L583) serializes permission updates before publishing the new length. The underlying operations include [POSIX mprotect](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/base/platform/platform-posix.cc#L575-L596) and [Windows MEM_COMMIT](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/base/platform/platform-win32.cc#L1055-L1069). [Chromium's default trap handler](https://github.com/chromium/chromium/blob/5b3864c30a2c5913c6adb438aec180e483633584/content/public/common/content_features.cc#L1379-L1390) covers selected desktop x86-64 and arm64 platforms. [V8 embedders](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/include/v8-initialization.h#L349-L369) can choose trap-based checking. Its [POSIX handler](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/trap-handler/handler-inside-posix.cc#L162-L201) redirects a recognized fault into engine code.
* **Firefox / SpiderMonkey.** [Buffer allocation](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/js/src/vm/ArrayBufferObject.cpp#L174-L261) uses a reservation plus commitment on Windows, or anonymous inaccessible mappings plus permission changes on common POSIX platforms. [Shared growth](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/js/src/vm/SharedArrayObject.cpp#L138-L175) makes the delta available before exposing the new length. Even [reserved address space](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/js/src/vm/ArrayBufferObject.cpp#L73-L108) can affect GC and limits. Its [signal handler](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/js/src/wasm/WasmSignalHandlers.cpp#L547-L578) saves internal state. The [out-of-bounds case](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/js/src/wasm/WasmBuiltins.cpp#L1056-L1082) reports an error and returns no resumption address.
* **Safari / JavaScriptCore.** [Wasm allocation](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/wasm/WasmMemory.cpp#L157-L273) charges the initial byte count against an [engine budget](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/runtime/BufferMemoryHandle.cpp#L197-L214) and can use either signaling memory or explicit bounds checks. The [fault handler](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/wasm/WasmFaultSignalHandler.cpp#L78-L110) classifies out-of-range memory faults. [Shared Wasm growth](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/wasm/WasmMemory.cpp#L310-L326) calls [SharedArrayBufferContents::tryGrow](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/runtime/ArrayBuffer.cpp#L733-L761). It calls [zeroFill](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/runtime/ArrayBuffer.cpp#L51-L70) for the new range. Below 1 MiB that helper uses memset. At or above 1 MiB it sends aligned interiors to [the POSIX allocator](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/WTF/wtf/posix/OSAllocatorPOSIX.cpp#L325-L360), which can use MADV_ZERO on Darwin, MADV_DONTNEED on Linux or fresh anonymous mappings. This is a specific reason to test growth in moderate batches on Apple hardware. It does not establish a measured optimum.

For Lowland, report logical VMA commitment, resident guest frames, Wasm length and browser footprint separately. Starting the machine with the full address-space limit could incur address-space, commitment, GC or memory pressure failures before Linux touches those bytes. Freeing a frame in Linux makes it reusable inside the machine. There is no portable per-page release to the browser.

## What memory control would change

The [active proposal tracker](https://github.com/WebAssembly/proposals#phase-1---feature-proposal-cg) places Memory Control in phase 1. The [overview](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/Overview.md#proposed-changes) describes alternative designs. There is no settled map/protect/discard API.

* [Virtual mode](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/virtual.md) starts pages inaccessible. Its proposed core map takes an address, size and protection, returning an aligned address for an anonymous mapping. Existing overlapping mappings are currently rejected. Unmap tolerates holes. Protect changes already-mapped ranges to none, read or read-write, subject to host constraints. File views would need host support. The map signature contains no existing-frame operand. The sketch supplies neither a general Linux PFN alias operation nor a guest callback that retries a failed access.
* [Mappable prefix](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/mappable.md) explores mapping host buffers or file-like objects into a low-address region outside the ordinary JS buffer view. Its API and failure semantics remain open. [Static protection](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/static-protection.md) instead proposes ordered no-access, read-only and writable sections. This does not describe arbitrary per-page permission changes.
* [Discard](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/discard.md) proposes zeroing a range and allowing physical reclamation. A zero-filled range remains accessible with the same linear size. The draft describes page rounding and traps on an out-of-bounds range. Even the return type is under discussion in [proposal change 27](https://github.com/WebAssembly/memory-control/pull/27). [Lazy commit](https://github.com/WebAssembly/memory-control/blob/main/proposals/memory-control/Overview.md#lazy-commit) is discussed separately.
* [V8's experimental flag](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/flags/feature-flags.h#L63-L96) gates [MemoryMapDescriptor](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/wasm/wasm-js.cc#L3402-L3406). The [mapping prototype](https://github.com/v8/v8/blob/cd603475238c27da4f59627bd5acc9e15c5b5ed5/src/wasm/wasm-memory-map-descriptor.cc#L74-L146) uses non-Android Linux facilities and explicitly rejects shared memory and memory64. [Firefox's preference](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/modules/libpref/init/StaticPrefList.yaml#L10505-L10510) defaults to false. Its [discard prototype](https://github.com/mozilla-firefox/firefox/blob/9916acd6c27344b937bb7311902f6718f640a97d/js/src/wasm/WasmJS.cpp#L3638-L3673) requires aligned byte arguments, unlike the sketch's rounding. The [JSC Memory prototype](https://github.com/WebKit/WebKit/blob/f457e34067b17de4f0bd33ea0d23f1d880c87c95/Source/JavaScriptCore/wasm/js/WebAssemblyMemoryPrototype.cpp#L41-L68) exposes growth and buffer operations. None of these provides a shipping portable mapping path.

## Local cross-check

An untimed shell check on CPU 16–21 used Node 26.15.0, SpiderMonkey 140.16.0 and WebKitGTK JSC 2.54.3. All three reported no map, protect or discard methods and no MemoryMapDescriptor. A Wasm load at byte 65,536 of a one-page shared memory inside try_table with catch_all reached JS as a RuntimeError. After JS grew memory by one page, a **new** call returned zero. The old fixed-size shared buffer still exposed 65,536 bytes and the current one exposed 131,072. Both wait widths returned 1 for a mismatch and notify returned 0 with no waiters. This checks the local shells only. It exercises neither a blocking wakeup nor a Safari installation.

<details>
<summary>Reproduce the untimed shell probe from the engines directory</summary>

```bash
cd /home/me/lowland-mmu/engines
taskset -c 16-21 bash -se <<'PROBE'
source probe/tools
bytes=$(wat2wasm --enable-threads --enable-exceptions - -o - <<'WAT' | od -An -v -tu1 | xargs | tr ' ' ','
(module
  (import "env" "ram" (memory 1 3 shared))
  (func (export "wait32") (result i32)
    i32.const 0 i32.const 1 i64.const 0 memory.atomic.wait32)
  (func (export "wait64") (result i32)
    i32.const 0 i64.const 1 i64.const 0 memory.atomic.wait64)
  (func (export "notify") (result i32)
    i32.const 0 i32.const 1 memory.atomic.notify)
  (func (export "oob") (result i32)
    block
     try_table (catch_all 0)
       i32.const 65536 i32.load return
     end
    end i32.const -1))
WAT
)
test -n "$bytes"
src="const ram=new WebAssembly.Memory({initial:1,maximum:3,shared:true}); const m=new WebAssembly.Module(new Uint8Array([$bytes]));"
src+="const e=new WebAssembly.Instance(m,{env:{ram}}).exports; const old=ram.buffer; const log=typeof print==='function'?print:console.log;
let unwind=false;
try { e.oob() } catch(err) { if(!(err instanceof WebAssembly.RuntimeError)) throw err; unwind=true; }
const w32=e.wait32(),w64=e.wait64(),notify=e.notify(),prev=ram.grow(1);
log(JSON.stringify({unwind,w32,w64,notify,prev,old:old.byteLength,now:ram.buffer.byteLength,zero:e.oob(),names:Object.getOwnPropertyNames(WebAssembly.Memory.prototype),map:typeof WebAssembly.MemoryMapDescriptor}))"
node -e "$src"; "$SM" -e "$src"; "$JSC" -e "$src"
PROBE
```

</details>

