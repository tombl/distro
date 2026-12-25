# File-backed initial data ABI (packer + binfmt_wasm.c owner)

Status 07:06 UTC: implemented, committed locally, NOT yet kernel-built/booted.
- distro ae68ff2bd `scripts/pack-wasm-data.mjs` + `.test.mjs` (6/6 pass incl.
  real busybox + mmu-timer, and transform_user_module on packed output).
- linux e46652db binfmt_wasm.c only (+111 lines): parse table pre-PONR,
  bounds vs compile_end pages pre-PONR, vm_mmap extents after the anon image.
- Packed samples: /home/me/lowland-mmu/packed/{busybox,mmu-timer}
  (busybox: VA 0x800000+192K and 0x860000+64K (flag page); file +146K).

## Idea
A post-link packer runs LLD's init-once start function (`__wasm_init_memory`)
at pack time, writes the resulting initial bytes page-aligned into the file,
and sets the init flag to 2 ("done") in that image. At exec the kernel maps
those pages MAP_PRIVATE (COW) from the executable at their VA. The unchanged
start function then sees flag == 2, skips memory.init/memory.fill and only runs
data.drop. Code section, start, exports, TLS untouched; module stays a normal
Wasm module. Unpacked modules behave exactly as today.

## Layout (fixed offsets; whole header fits in bprm->buf, 256 bytes)
```
0   "\0asm" 01 00 00 00
8   0x00                         custom section id
9   section size, 5-byte padded LEB128 (body = bytes 14 .. 14+size)
14  0x0d "lowland.image"         name (13 bytes) -> ends at 28
28  u32le version = 1
32  u32le count, 1..8
36  count x { u32le vaddr, u32le offset, u32le size }
```
- vaddr, offset, size: multiples of 65536 (PAGE_SIZE), size > 0.
- Extents sorted by vaddr, non-overlapping; payload lies inside the custom
  section body (offset >= 36 + 12*count, offset+size <= 14+section size).
- File bytes [offset, offset+size) are the initial contents of VA
  [vaddr, vaddr+size). Everything else in the image is zero (anon).
- vaddr+size <= initial memory pages * 64 KiB (env.memory min, i.e. the
  image the kernel already maps).
- Kernel: fail closed (-ENOEXEC) on bad version/count/alignment/bounds,
  before the point of no return. No custom section at offset 8 with this name
  => unchanged path.

## Kernel (binfmt_wasm.c only)
After the anon image `[0, pages*64K)` is mapped: for each extent
`vm_mmap(bprm->file, vaddr, size, PROT_READ|PROT_WRITE,
MAP_FIXED|MAP_PRIVATE, offset)`. Requires file-backed private faults to work
in arch/wasm fault handling (generic handle_mm_fault / filemap_fault).

## Packer preconditions (else exit non-zero, file untouched)
- Start function exactly LLD's shared-memory `__wasm_init_memory` shape:
  cmpxchg(flag,0,1) br_table; i32.const dst / 0 / len + memory.init seg
  (full passive segment) or memory.fill 0; atomic.store flag 2; notify; wait;
  data.drop*. No locals.
- No active data segments. Segments initialized there are emptied (they are
  dropped right after start anyway); other passive segments (e.g. .tdata,
  used by __wasm_init_tls) are kept byte-identical.
- All writes and the flag fit in the initial memory.
- TLS: unaffected (.tdata isn't in __wasm_init_memory; __tls_base is a global).

## Host / transformer
No change needed: transformer omits custom sections; passive segments stay
passive; __lowland_init calls the unchanged start function.

## Test plan for parent (kernel build owner)
1. Build linux e46652db (only binfmt_wasm.c changed); expect no warnings in it.
2. Unpacked regression: boot current mmu-busybox unchanged -> identical
   behaviour (table absent => old path).
3. Packed boot: replace /bin/busybox in the image with
   /home/me/lowland-mmu/packed/busybox; boot to shell; run `echo hi`,
   `ls /`, `busybox --list | wc -l` (exercises rodata), a pipeline
   (`ls / | wc -l`, fork+exec of a packed file twice => page-cache sharing).
4. COW: `sh -c 'x=1; (x=2; echo $x); echo $x'` and run the same program in two
   concurrent processes; writes to .data must not leak across processes or
   back into the file (cmp the binary with the original after the run).
5. Timer: run packed mmu-timer the way the unpacked one is run; compare
   output/timing.
6. Fail closed: corrupt byte 32 (count=0) of a copy of packed busybox ->
   exec must fail with ENOEXEC ("Exec format error"), no crash, before PONR
   (parent shell survives).
7. If (3) traps in the start function with an out-of-bounds memory.init,
   the extents were not mapped (flag read 0): check vm_mmap result / file
   private fault path in fault.c (handle_mm_fault on a file VMA).
Integration with packaging (.nix) not done: recipes are off-limits for me;
suggested hook = run the packer as a post-link step on every user executable,
failing the build if it throws (fail-closed means unpacked binaries still work,
so a soft "skip on error" is also safe).
