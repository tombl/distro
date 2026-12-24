// SPDX-License-Identifier: MIT

// What can't apply to Lowland, so isn't counted. A test that merely isn't
// supported yet doesn't belong here: it stays a skip or failure in expected.tsv.

/** Areas to leave out whole, on both sides. */
export const AREAS: readonly (readonly [reason: string, tests: RegExp])[] = [
  [
    "shared libraries: programs are linked statically",
    /^libc-test\/(functional\/(dlopen|tls_\w+_dlopen)|regression\/tls_get_new-dtv)$/,
  ],
  ["kernel modules", /^ltp\/(delete|finit|init)_module\d+$/],
  [
    "hardware: other processors, ports and memory protection keys",
    /^ltp\/(arch_prctl|cacheflush|ioperm|iopl|modify_ldt|pkey|set_thread_area|switch)\d+$/,
  ],
  [
    "NUMA and swap",
    /^ltp\/(get_mempolicy|mbind|migrate_pages|move_pages|set_mempolicy|swapoff|swapon)\d+$/,
  ],
  [
    "debugging and tracing other programs, or the kernel",
    /^ltp\/(bpf_\w+|perf_event_open\d+|process_vm_\w+|ptrace\d+|userfaultfd\d+)$/,
  ],
  [
    "administration of a real machine: disk quotas, key rings and rebooting",
    /^ltp\/(acct|add_key|keyctl|quotactl|reboot|request_key)\d+$/,
  ],
];

/**
 * What the platform leaves undeclared, since no program can have it. A test
 * that uses one doesn't compile, and is skipped here but not natively.
 */
export const ABSENT: readonly (readonly [reason: string, names: RegExp])[] = [
  ["needs fork()", /^(_?v?fork|_Fork|forkpty|daemon)$/],
  [
    "needs mmap()",
    // libc-test's t_vmfill() maps all the memory there is.
    /^t_vmfill$|^(__)?(mmap(64)?|munmap|mremap|mprotect|msync|(posix_)?madvise|m(un)?lock(2|all)?|mincore|remap_file_pages|brk|sbrk|(PROT|MAP|(POSIX_)?MADV|MCL|MREMAP|MS)_[A-Z]+)$/,
  ],
];
