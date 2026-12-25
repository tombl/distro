from pathlib import Path
p=Path("linux/arch/wasm/mm/pgtable.c")
s=p.read_text().replace(' * Each slot has one writer, the task running on that CPU. A worker gives',''' * Only the task on this CPU changes the owner or epoch. Invalidators
 * can set the low bit to request a wakeup for this interval. A worker gives''')
s=s.replace('struct wasm_translation {','''#define WASM_TLB_WAITERS 1ULL

struct wasm_translation {''')
s=s.replace('	atomic64_set_release(&slot->owner, 0);','''	u64 owner = atomic64_xchg_release(&slot->owner, 0);

	if (unlikely(owner & WASM_TLB_WAITERS))
		__builtin_wasm_memory_atomic_notify((void *)&slot->owner.counter, INT_MAX);''')
s=s.replace('struct wasm_translation *slot = &translation[raw_smp_processor_id()];\n\n	u64 owner = atomic64_xchg_release', 'struct wasm_translation *slot = &translation[raw_smp_processor_id()];\n	u64 owner = atomic64_xchg_release')
a=s.index('		u64 owner = atomic64_read_acquire(&slot->owner);')
b=s.index('\n	}\n}',a)
s=s[:a]+'''		u64 owner = atomic64_read_acquire(&slot->owner);
		u64 expected;

		BUILD_BUG_ON(__alignof__(struct mm_struct) < 2);
		if ((u32)(owner & ~WASM_TLB_WAITERS) != (unsigned long)mm)
			continue;
		/*
		 * Mark exactly this user interval. If another invalidator
		 * got there first, share its wakeup. A change of owner or
		 * epoch means this reader already dropped its translations.
		 * wait64 checks the value again while joining the wait queue,
		 * closing the race with a release just before the wait.
		 */
		expected = owner | WASM_TLB_WAITERS;
		if (owner != expected)
			atomic64_cmpxchg(&slot->owner, owner, expected);
		while (atomic64_read_acquire(&slot->owner) == expected)
			__builtin_wasm_memory_atomic_wait64(&slot->owner.counter,
							  expected, -1);'''+s[b:]
p.write_text(s)
