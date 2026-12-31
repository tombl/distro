// SPDX-License-Identifier: MIT

// What can't apply to Lowland. A test of something that merely isn't supported
// yet doesn't belong here: expected.txt lists it.

const AREAS: readonly (readonly [reason: string, names: RegExp])[] = [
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

const UNDECLARED =
  /(?:undeclared (?:function|identifier) '|undefined symbol: |error: (?=\w+ not defined))(\w+)/g;

/** What the platform doesn't declare, since no program can have it. */
const ABSENT: readonly (readonly [reason: string, names: RegExp])[] = [
  ["fork()", /^(_?v?fork|_Fork|forkpty|daemon)$/],
  [
    "mmap()",
    // libc-test's t_vmfill() maps all the memory there is.
    /^t_vmfill$|^(__)?(mmap(64)?|munmap|mremap|mprotect|msync|(posix_)?madvise|m(un)?lock(2|all)?|mincore|remap_file_pages|brk|sbrk|(PROT|MAP|(POSIX_)?MADV|MCL|MREMAP|MS)_[A-Z]+)$/,
  ],
];

/** Why a test can't apply, from its name and what it, or the compiler, said. */
export function inapplicable(name: string, output: string): string | undefined {
  for (const [reason, names] of AREAS) if (names.test(name)) return reason;
  // What forkless-library.patch says when a test wants what it leaves out.
  if (/no fork/.test(output)) return "fork()";
  if (/need shared memory/.test(output)) return "mmap()";
  for (const [, missing] of output.matchAll(UNDECLARED))
    for (const [reason, names] of ABSENT) if (names.test(missing!)) return reason;
  return undefined;
}

export interface Expected {
  readonly known: ReadonlyMap<string, { readonly status: string; readonly cause: string }>;
  readonly slow: ReadonlySet<string>;
}

/**
 * Reads expected.txt. "[cause]" starts a section, and a line in it has a result
 * and a test, or several whose names differ in one place: a/{1-1,2-1}.
 */
export function parse_expected(text: string): Expected {
  const known = new Map<string, { status: string; cause: string }>();
  const slow = new Set<string>();
  let cause = "";
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      cause = line.slice(1, -1);
      continue;
    }
    const [, status, before, list, after] = /^(\w+) ([^{]+)(?:\{(.*)\}(.*))?$/.exec(line)!;
    for (const item of list?.split(",") ?? [""]) {
      const name = `${before}${item}${after ?? ""}`;
      if (status === "slow") slow.add(name);
      else known.set(name, { status: status!, cause });
    }
  }
  return { known, slow };
}
