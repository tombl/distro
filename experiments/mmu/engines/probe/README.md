# Wasm translation on SpiderMonkey Ion and JavaScriptCore OMG

On this x86-64 machine JavaScriptCore GTK 2.54.3 compiled each i32.atomic.load used to read a PTE into a locked read-modify-write with a zero addend. SpiderMonkey 140.16.0 Ion emitted a plain mov after checking alignment. This makes the frequency of PTE reads particularly important in Linux WebKit. An owner-only software TLB avoids atomic traffic on hits and retains atomic PTE reads on refills. The companion ring experiment measures this design under collisions.

These are engine-shell component measurements. They do not establish Safari performance or AArch64 instruction selection. The JavaScriptCore and SpiderMonkey builds differ from the source snapshots in the parent directory. The assembly below came directly from the installed binaries.

## Test and results

The microbenchmark models the hot getc_unlocked path observed 67,108,865 times in each of the unmodified BusyBox grep and wc profiles. It loads FILE+4 and FILE+8, exits at EOF, writes FILE+4 and reads a byte through the old pointer. The source and destination are in separate 64 KiB pages. All translations have nonzero displacement. The grouped variant checks that the FILE span fits one page with all required read, accessed, write and dirty bits, and uses the original sequence on a miss. The byte requires a separate translation. The fallback preserves read-only EOF and faults only on an actual denied access. The fixture verifies those cases, a split field over unrelated physical frames, every batch checksum and the final pointer. No faults, polls or competing workers occur during timing. The slow imports are models of the memory operations, without Linux.

P50/P90 nanoseconds per character, 25 warmup rounds, 100 measured rounds in deterministic shuffled order. Each sample is 128 runs of 1024 characters in one Wasm call. One shared memory, Intel Core i9-12900KS, CPUs 16–23. JSC uses synchronous compilation for repeatable tiering. The controls labeled plain use non-atomic private metadata to isolate the instruction cost. They would be incorrect as a drop-in substitute for concurrently changing Linux PTEs.

| Version | Ion | JSC OMG | Node 26.15.0 |
|---|---:|---:|---:|
| Direct physical | 1.63/1.66 | 1.01/1.03 | 0.70/1.01 |
| Four same-module access helpers | 10.54/10.57 | 27.92/28.06 | 10.03/10.05 |
| Four inline translations | 6.60/6.97 | 25.68/25.72 | 9.52/9.54 |
| Grouped, two atomic translations | 3.27/3.29 | 13.66/13.68 | 3.77/3.79 |
| Grouped, additional final alignment mask | 4.01/4.04 | 13.93/13.96 | 4.03/4.05 |
| Grouped, root in word units | 3.29/3.49 | 13.65/13.68 | 3.78/4.22 |
| Grouped, combine both guards with OR | 3.58/3.78 | 13.91/13.93 | 4.03/4.20 |
| Grouped, nested if/else | 3.78/3.79 | 13.66/13.68 | 4.03/4.03 |
| Grouped, plain metadata control | 3.27/3.29 | 3.51/3.54 | 3.51/3.53 |

The two separate br_if guards to a shared cold exit performed consistently well. An extra AND with -4 or re-expressing the address as (wordRoot + vpn) << 2 did not eliminate the native alignment branch in either optimized engine. The more elaborate forms did not justify changing the simple address expression. The raw JSON also includes SpiderMonkey Baseline and JSC BBQ-only runs. The shifts, displacement encoding and slow controls are visible in the corresponding WAT files.

## Native evidence

* In ion-group-getc.s, tests at 0x3c and 0x92 are followed by conditional jumps and ordinary PTE loads. Both tests remain in ion-groupMask-getc.s and ion-groupWords-getc.s. Ion did not inline the four helper calls in ion-helpers-getc.s.
* In omg-group-getc.s lines 25–32 and 47–52 show test $3 and lock xaddl, followed by the read/write mask 0x5f or read mask 0x4d. The zero addend is visible in the immediately preceding xor and mov. omg-repeat-getc.s contains four locked reads. omg-groupPlain-getc.s contains zero. The lower-tier bbq-group.log independently shows the same two lock xaddl operations. The full OMG IR and native output remain in the matching .log files.
* The supplied SpiderMonkey snapshot in ../sm/WasmIonCompile.cpp, lines 1496–1526 and 7138–7152, only skips the atomic alignment check for a provably aligned constant address at that stage. ../jsc/WasmOMGIRGenerator.cpp, lines 3039–3079, adds the atomic alignment check and annotates the load as fenced. The native output, rather than that higher-level annotation alone, establishes the actual lowering for the installed builds.

## Local reproduction

Use the saved Nix store tools from this directory. The sm symlink is the binary cache output of spidermonkey_140 from the distro's pinned nixpkgs. The tools file selects the installed WebKitGTK 2.54.3 ABI 6.0 shell. Outputs of the compare script are the raw sample arrays in ion.json, omg.json, baseline.json, bbq.json and node.json and a table with min, P50, P90 and max.

    cd /home/me/lowland-mmu/engines/probe
    taskset -c 16-23 python3 generate.py
    bash compare
    bash disasm direct helpers repeat mask group groupWords groupMask groupDelta groupShift groupPlain groupOr groupElse
    source tools
    taskset -c 22 "$JSC" --dumpBBQDisassembly=true --useOMGJIT=false --useConcurrentJIT=false --numberOfWasmCompilerThreads=1 bench.js -- group > bbq-group.json 2> bbq-group.log

The release SpiderMonkey shell lacks an integrated disassembler. sm-dis.py uses wasmExtractCode and x86-64 objdump. This build prepends padding to the code bytes while its segment table starts at zero. The script locates the generated prologue and checks it again for every extracted function before decoding.
