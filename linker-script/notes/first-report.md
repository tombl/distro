wasm-ld should share lld's linker-script **lexer** and get its own small parser for the 10 constructs the kernel's script really uses. With that, the kernel can use upstream's `vmlinux.lds.h` unedited, and 28 generic kernel files can go back to upstream. Nothing here boots yet. What I need: a yes or no on the pick in the first section.

`arch/wasm` reads section addresses out of the linked kernel with a Perl script and passes them back in at boot, because wasm-ld has no `-T`. This document lists what that costs, proposes the smallest linker change that removes it, and shows the script I expect to work. It measures against `wasm` 1924d3a0aac8 and the LLVM 23 branch (4e2a1ee2c5e5).

## Share the lexer, write a small parser

| | Lines in `lld/wasm` for reading scripts | Lines changed in `lld/ELF` and `lld/Common` | Commits upstream made to the shared or copied files since January 2024 |
| --- | --- | --- | --- |
| Share lexer and parser | about 0 | 2,347 moved, at least 262 rewritten, plus the script types in `LinkerScript.h` | 86 |
| Copy both, as joelseverin did | 1,781 | 0 | 69 to port by hand |
| **Share the lexer, own parser (my pick)** | about 200 (estimate) | 360 moved, 28 changed (done, not compiled yet) | 19, in files git can follow through the move |
| Own lexer and parser | about 260 (estimate) | 0 | 0 |

The lexer only needs ELF for the sysroot path and for reporting errors, so moving it is mechanical. The parser is different: 262 of its 1,953 lines use ELF sections, symbols, memory regions, program headers or symbol versions, and it creates ELF output sections while it parses. Sharing it means redesigning a file that ELF maintainers already want to rework ([the RFC](https://discourse.llvm.org/t/rfc-improve-linker-script-handing-in-lld/80866)).

Upstream could plausibly take the pick, since `lld/wasm` already ports small pieces of `lld/ELF`. That's my judgement: I found no upstream discussion of linker scripts for wasm-ld. If you'd rather leave ELF's files alone in the fork, the last row costs about 60 more lines and nothing else changes.

Placing the data is separate from parsing and costs about the same in every row: roughly 200 lines, against 225 in joelseverin's `runScript()`.

## The script calls upstream's macros, and that needs 10 constructs

This is the draft of `arch/wasm/kernel/vmlinux.lds.S`. I have run it through the preprocessor with today's config, but not through a linker.

```
jiffies = jiffies_64;

SECTIONS
{
	. = ALIGN(PAGE_SIZE);
	_stext = .;
	.text : {
		NOINSTR_TEXT SCHED_TEXT LOCK_TEXT KPROBES_TEXT
		ENTRY_TEXT IRQENTRY_TEXT SOFTIRQENTRY_TEXT
	}
	_etext = .;

	RO_DATA(PAGE_SIZE)

	_sdata = .;
	RW_DATA(L1_CACHE_BYTES, PAGE_SIZE, THREAD_SIZE)
	EXCEPTION_TABLE(4)
	_edata = .;

	. = ALIGN(PAGE_SIZE);
	__init_begin = .;
	INIT_TEXT_SECTION(PAGE_SIZE)
	INIT_DATA_SECTION(16)
	PERCPU_SECTION(L1_CACHE_BYTES)
	. = ALIGN(PAGE_SIZE);
	__init_end = .;

	BSS_SECTION(0, 0, 0)
	_end = .;

	/DISCARD/ : { *(.modinfo) }
	DISCARDS
}
```

After preprocessing, only this is left: `SECTIONS`, output sections, the location counter, symbol assignment, `ALIGN(n)`, `AT(ADDR(x) - 0)`, `KEEP`, `SORT` and `SORT_BY_ALIGNMENT`, `/DISCARD/`, and the ignored word `CONSTRUCTORS`. Expressions use `+`, `-`, `<<` and parentheses. `PROVIDE`, `ASSERT`, `ENTRY`, `MEMORY` and `PHDRS` do not appear, so they would be link errors, as would a data section no rule places.

Three rules differ from ELF:

- Code has no address, and the object file does not keep a function's section name. Text patterns therefore match nothing, `_stext` equals `_etext`, and `is_kernel_text()` is false for everything, as it is today.
- An `AT()` address must equal the section's own address, or the link fails.
- Gaps inside a section are zeroed at boot instead of being stored in the file. The 128 KB `init_stack` is one of those gaps.

## 28 generic files changed only because there is no script

| File, against v7.1.5 | Why it differs |
| --- | --- |
| `include/linux/init.h`, `include/linux/moduleparam.h`, `init/main.c`, `kernel/params.c`, `kernel/ksysfs.c`, `lib/buildid.c`, `drivers/base/firmware_loader/builtin/main.c` | Section boundaries are pointers filled at boot, not arrays |
| `include/linux/percpu-defs.h` | Per-cpu remap hook, and an `#ifndef per_cpu_ptr` nothing uses |
| `kernel/sched/`: `sched.h`, `core.c`, `deadline.c`, `ext.c`, `fair.c`, `idle.c`, `rt.c`, `stop_task.c` | A rank field and table replace the linked order of the scheduler classes |
| `drivers/of/Kconfig`, `drivers/of/of_reserved_mem.c`, `include/linux/of_reserved_mem.h`, `drivers/irqchip/Kconfig` | Device tables with no start symbol are configured out |
| `kernel/time/timer.c` | `jiffies` is an alias in C |
| `mm/mm_init.c` | Prints no code, data or init sizes |
| `lib/vsprintf.c` | Accepts pointers below `PAGE_SIZE`, probably because data starts at 1024 |
| `scripts/Makefile.vmlinux_o`, `scripts/link-vmlinux.sh` | Link without a script |
| `include/linux/initrd.h`, `init/initramfs.c`, `usr/initramfs_data.S` | The host loads the built-in initramfs |

In `init/main.c` and `kernel/sched/core.c`, a few unrelated lines stay. In `arch/wasm`, `sections.pl` (74 lines), `sections.c` (165), most of `asm/sections.h` (51) and `asm/percpu.h` (10) go, as do the wasm2wat and objcopy steps. In distro, `boot.ts` stops parsing `.linux.sections` and filling `chosen.sections`.

Four changes look related but stay. `KALLSYMS` stays off because functions have no addresses. `init/main.c` still skips `do_ctors()`, because wasm-ld calls constructors itself. `scripts/Makefile.dtbs` works around the assembler, not the linker. The top `Makefile` skips `modpost`, which only reads ELF.

Today's workaround also has a bug: it looks for `.data.once`, but the kernel's section is `.data..once`. `clear_warn_once` therefore clears nothing. A script fixes that.

## Linking the initramfs in looks right

The built-in initramfs is 512 bytes, so linking it adds no meaningful size. It would remove the `.linux.initramfs` section, the `boot.get_initramfs` import and the last objcopy step, which makes `vmlinux.wasm` the linker's direct output. The host would do two jobs fewer: parse section addresses, and copy this archive. I'll build it with the prototype unless it makes the module or the boot worse.
