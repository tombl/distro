// SPDX-License-Identifier: MIT

// Says where the wall time of each workload went, from a perf recording that
// run.ts --profile made:
//
//   node bench/workloads/profile.ts FILE.data [--kernel <linux source>] [--functions 15]
//
// perf records every switch of every thread, so the time in which no thread
// ran is exact: nothing here waits for the outside, so each such gap is a
// wakeup that took its time. Time in which threads ran is shared out by
// sampling: each instant counts once, split between the threads of the guest
// and the page that ran, or if only V8's helpers did, between those. Samples
// miss the host's kernel, whose share is what they leave of the time on a CPU.

import { spawn } from "node:child_process";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { Sample } from "./host.ts";

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    kernel: { type: "string", default: process.env.LINUX_SOURCE },
    functions: { type: "string", default: "12" },
  },
});
const data = positionals[0]!;
const { samples, offset } = JSON.parse(readFileSync(`${data}.json`, "utf8")) as {
  samples: Sample[];
  offset: number;
};
const PERIOD = 1 / 2000;

/** The kernel's subsystems, by the file that defines a function. The first match wins. */
const FILES: [RegExp, string][] = [
  [/^arch\/wasm\/kernel\/(binfmt_wasm|exec_cache|fork|process)/, "exec and process start"],
  [/^arch\/wasm\/kernel\/(syscall|signal)/, "system call entry"],
  [/^arch\/wasm\/kernel\/(idle|irq|smp|time)/, "scheduling and wakeups"],
  [/^arch\/wasm\/(lib|mm|include\/asm\/(uaccess|string|page))/, "memory copying"],
  [/^arch\/wasm/, "system call entry"],
  [/^kernel\/(exit|wait|pid)|^kernel\/signal/, "exit and wait"],
  [/^kernel\/(fork|exec|cred|umh|nsproxy|cgroup)|^fs\/(exec|binfmt)/, "exec and process start"],
  [
    /^kernel\/(sched|locking|rcu|time|irq|futex|smp|softirq|workqueue|kthread|entry|stop_machine)/,
    "scheduling and wakeups",
  ],
  [/^fs\/overlayfs/, "overlayfs"],
  [/^fs\/erofs|^lib\/zlib_inflate/, "EROFS"],
  [/^fs\/ramfs|^mm\/shmem|^fs\/libfs/, "tmpfs"],
  [/^fs\/(fuse)/, "virtio-fs"],
  [/^fs\/(pipe|splice)/, "pipes"],
  [/^fs\/(proc|kernfs|sysfs|devpts)/, "proc and sysfs"],
  [/^fs\//, "VFS"],
  [/^net\/vmw_vsock|vsock/, "vsock"],
  [/^net\/|^drivers\/net|virtio_net/, "network"],
  [/^block\/|^drivers\/block/, "block I/O"],
  [/^drivers\/virtio/, "virtio queues"],
  [/^drivers\/(tty|char)/, "terminals"],
  [/^mm\/filemap|^mm\/(readahead|page-writeback|truncate|swap|folio)/, "page cache"],
  [/^mm\/|^lib\/(maple|xarray|radix)/, "kernel memory management"],
  [/^lib\/(iov_iter|string|usercopy)/, "memory copying"],
];

/** Which file defines each function of the kernel, by a search of its source. */
function kernel_files(source: string) {
  const files = new Map<string, string>();
  const directories =
    "arch/wasm,block,drivers/{block,char,tty,virtio},fs,init,ipc,kernel,lib,mm,net,security,include/linux,include/net";
  const paths = globSync([`{${directories}}/**/*.{c,h}`, "drivers/net/*.c"], { cwd: source });
  for (const path of paths) {
    const text = readFileSync(join(source, path), "utf8");
    for (const [, name] of text.matchAll(
      /^(?!#|\s|\/|typedef|struct \w+ \{|extern)[\w \t*]*?\b(\w+)\([^;]*?(?:\)|,|\n)/gm,
    ))
      if (path.endsWith(".c") || !files.has(name!)) files.set(name!, path);
    for (const [, name] of text.matchAll(/^(?:COMPAT_)?SYSCALL_DEFINE\d\((\w+)/gm))
      for (const prefix of ["__se_sys_", "__do_sys_", "sys_", "__wasm_sys_"])
        files.set(prefix + name, path);
  }
  return files;
}
const files =
  flags.kernel && existsSync(flags.kernel) ? kernel_files(flags.kernel) : new Map<string, string>();

/** The kernel's functions by index, which tells them from a program's of the same name. */
function kernel_names() {
  const bytes = readFileSync(new URL("../../assets/vmlinux.wasm", import.meta.url));
  const names = new Map<number, string>();
  let at = 8;
  const leb = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++]!;
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
  };
  const text = () => {
    const length = leb();
    return bytes.toString("latin1", at, (at += length));
  };
  while (at < bytes.length) {
    const id = bytes[at++];
    const size = leb();
    const end = at + size;
    if (id === 0 && text() === "name")
      while (at < end) {
        const kind = bytes[at++];
        const size = leb();
        const next = at + size;
        if (kind === 1) for (let count = leb(); count > 0; count--) names.set(leb(), text());
        at = next;
      }
    at = end;
  }
  return names;
}
const kernel_functions = kernel_names();

const PROFILER = "the profiler";
const HOST: [RegExp, string][] = [
  // Every process writes the names of its functions for perf again.
  [
    /LogCode|LogWasmCode|LookupFunctionName|PerfBasicLogger|CodeEventLogger|_Rb_tree_increment/,
    PROFILER,
  ],
  [
    /Liftoff|liftoff|Turboshaft|turboshaft|compiler::|wasm::.*(Compil|Decod|Valid|Function[A-Z]\w*Decoder|NativeModule|AsyncStream|WireBytes|CodeManager)|regalloc|Wasm\w*Compil|v8::internal::Assembler|MacroAssembler|InstructionSelector|JumpThreading/,
    "wasm compiling",
  ],
  [
    /Mark(ing|Compact)|Scaveng|Sweep|Heap::|GCTracer|ConcurrentMark|cppgc|Evacuat|YoungGen|LocalHeap|GlobalHandles/,
    "garbage collection",
  ],
  [
    /wasm::(Instance|Import|Instantiat|WasmInstance|Trusted)|InstanceBuilder|WasmMemoryObject|BackingStore|WebAssembly(Instance|Memory|Module)|WasmTrustedInstance|WasmDispatchTable|JSToWasm|WasmTableObject/,
    "exec and process start",
  ],
  [
    /Deserializer<|Snapshot|CalculateLineEnds|Scanner|Parser|Preparse|StringTable|NameToIndex|Isolate::Init|Bootstrapper|node::(Environment|Realm|Bootstrap|CreateEnv|builtins|InitializeC|IsolateData|binding)|interpreter::|BytecodeGen|Genesis|ReadOnly/,
    "starting workers",
  ],
  [
    /Serializ|Messag|MessagePort|uv_async|uv__async|node::worker|TransferD/,
    "messages between workers",
  ],
  [
    /FutexEmulation|AtomicsWait|futex|pthread_cond|pthread_mutex|lll_lock|WaitList/,
    "scheduling and wakeups",
  ],
  [/memcpy|memmove|memset|memory_copy|memory_fill|MemCopy|Relaxed_Mem/, "memory copying"],
];

/** The page's own modules, by file. */
const SCRIPTS: [RegExp, string][] = [
  [/\/devices\/block|\/devices\/storage|node\/storage/, "block I/O"],
  [/\/devices\/net|\/network\/|ethernet|offload|checksum|inet/, "network"],
  [/\/devices\/vsock/, "vsock"],
  [/\/guest\//, "guest agent"],
  [/\/virtio\//, "virtio queues"],
  [/machine\/(index|spawn|bus|exec-cache)/, "exec and process start"],
];
/** worker.js is one bundle, so its functions go by name. */
const WORKER: [RegExp, string][] = [
  [/^(read|write|write_zeroes|copy_bytes|kernel_bytes|user_bytes|user_extent)$/, "memory copying"],
  [/halt|wait|irq|now|timer|cpu_|notify|idle/, "scheduling and wakeups"],
  [/^kick|virtio|notify/, "virtio queues"],
  [/^(call|call_entry|call_start|unwind|syscall)/, "system call entry"],
  [/./, "exec and process start"],
];

function in_kernel(symbol: string) {
  const [, name, index] = /^JS:[*~^+]?(.*)-(\d+)-(turbofan|liftoff)$/.exec(symbol) ?? [];
  return name !== undefined && kernel_functions.get(Number(index)) === name;
}

const first = (table: [RegExp, string][], text: string) =>
  table.find(([pattern]) => pattern.test(text))?.[1];
const known = new Map<string, string>();
function classify(symbol: string, object: string): string {
  const key = `${symbol} ${object}`;
  let result = known.get(key);
  if (result === undefined) known.set(key, (result = classify_symbol(symbol, object)));
  return result;
}
export const plain = (symbol: string) =>
  symbol.replace(/^JS:[*~^+]?|^wasm:|^Function:/, "").replace(/-\d+-(turbofan|liftoff)$/, "");

function classify_symbol(symbol: string, object: string): string {
  if (/perf-\d+\.map/.test(object)) {
    const script = /^JS:\S*?(\S*) (file:\S+|node:\S+)/.exec(symbol);
    if (script) {
      const [, name, url] = script as unknown as [string, string, string];
      if (/machine\/worker\.js/.test(url))
        return first(WORKER, name.replace(/^[*~^+]/, "")) ?? "other JavaScript";
      return (
        first(SCRIPTS, url) ??
        (url.startsWith("node:") ? "Node's own JavaScript" : "other JavaScript")
      );
    }
    const wasm = /^JS:[*~^+]?(.*)-(\d+)-(turbofan|liftoff)$/.exec(symbol);
    if (wasm) {
      const [, name, index] = wasm as unknown as [string, string, string];
      if (kernel_functions.get(Number(index)) !== name) return "program code";
      const file = files.get(name.replace(/\.(constprop|isra|part|llvm)\.\d+$|\.\d+$/, ""));
      return (file && first(FILES, file)) ?? "other kernel";
    }
    // A worker's own JavaScript, or a program the page's isolate never held.
    if (symbol === "[unknown]") return "code without a name";
    return /[Ww]asm|JSToWasm|WasmToJS/.test(symbol) ? "wasm-JS boundary" : "other JavaScript";
  }
  return first(HOST, symbol) ?? (/node|v8/.test(object) ? "other V8 and Node" : "host libraries");
}

interface Totals {
  wall: number;
  idle: number;
  /** No thread ran, but one had been put off its CPU: the host was busy. */
  waiting: number;
  gaps: number[];
  busy: number;
  running: number;
  categories: Map<string, number>;
  functions: Map<string, number>;
  /** Time on a CPU less what samples explain, by whether the thread was still starting. */
  unexplained: { starting: number; started: number };
  /** Time in WebAssembly, by the compiler that made its code. */
  liftoff: number;
  turbofan: number;
  /** Time with this many threads of the guest and the page running. */
  parallel: number[];
}
const starts = samples.map(
  ({ start, ms }) => [(start - offset) / 1000, (start + ms - offset) / 1000] as const,
);
const totals: Totals[] = samples.map(() => ({
  wall: 0,
  idle: 0,
  waiting: 0,
  liftoff: 0,
  turbofan: 0,
  gaps: [],
  busy: 0,
  running: 0,
  categories: new Map(),
  functions: new Map(),
  unexplained: { starting: 0, started: 0 },
  parallel: [],
}));
const helper = /^(V8Worker|node-V8Worker|DelayedTask|libuv-worker|Signal|perf|WasmComp)/;
const add = (map: Map<string, number>, key: string, value: number) =>
  void map.set(key, (map.get(key) ?? 0) + value);

const script = spawn(
  "perf",
  [
    ...[
      "script",
      "-i",
      data,
      "--ns",
      "--show-switch-events",
      "--show-task-events",
      "-F",
      "comm,tid,cpu,time,event,ip,sym,dso",
    ],
  ],
  { stdio: ["ignore", "pipe", "ignore"] },
);
const line_pattern = /^\s*(.*?)\s+(\d+)\s+\[(\d+)\]\s+(\d+\.\d+):\s+(.*)$/;
// A worker is starting until it first runs the kernel.
const started = new Set<number>();
const phase = (tid: number) => (started.has(tid) ? "started" : "starting");
const running = new Map<number, { front: boolean; cpu: string }>();
const preempted = new Set<number>();
let foreground = 0;
let last = 0;
const threads = new Map<string, number>();

/** Shares out [last, time) among the workloads it lies in. */
function advance(time: number) {
  if (time <= last) return;
  for (let i = 0; i < starts.length; i++) {
    const from = Math.max(last, starts[i]![0]);
    const to = Math.min(time, starts[i]![1]);
    if (to <= from) continue;
    const total = totals[i]!;
    total.wall += to - from;
    total.running += (to - from) * running.size;
    if (running.size === 0) {
      if (preempted.size) {
        total.waiting += to - from;
        continue;
      }
      total.idle += to - from;
      total.gaps.push(to - from);
      continue;
    }
    total.busy += to - from;
    total.parallel[foreground] = (total.parallel[foreground] ?? 0) + to - from;
    for (const [tid, { front }] of running)
      if (front || foreground === 0)
        total.unexplained[phase(tid)] += (to - from) / (foreground || running.size);
  }
  last = time;
}
for await (const line of createInterface({ input: script.stdout })) {
  const match = line_pattern.exec(line);
  if (!match) continue;
  const [, comm, tid_text, cpu_text, time_text, rest] = match as unknown as string[];
  const tid = Number(tid_text);
  const time = Number(time_text);
  if (rest!.startsWith("PERF_RECORD_")) {
    const on = rest!.startsWith("PERF_RECORD_SWITCH IN");
    // A thread that exits is not switched out, so its exit counts as that,
    // as does another thread's arrival on its CPU.
    const left = on
      ? [...running]
          .filter(([other, { cpu }]) => cpu === cpu_text && other !== tid)
          .map(([other]) => other)
      : /^PERF_RECORD_(SWITCH OUT|EXIT)/.test(rest!)
        ? [Number(/^PERF_RECORD_EXIT\(\d+:(\d+)\)/.exec(rest!)?.[1] ?? tid)]
        : [];
    if (!on && !left.length) continue;
    advance(time);
    if (on) preempted.delete(tid);
    else if (rest!.includes("OUT preempt")) preempted.add(tid);
    for (const other of left) {
      if (rest!.startsWith("PERF_RECORD_EXIT")) preempted.delete(other);
      if (running.get(other)?.front) foreground--;
      running.delete(other);
      if (rest!.startsWith("PERF_RECORD_EXIT")) started.delete(other);
    }
    if (on && !running.has(tid)) {
      const front = !helper.test(comm!);
      running.set(tid, { front, cpu: cpu_text! });
      if (front) foreground++;
    }
    continue;
  }
  const index = starts.findIndex(([from, to]) => time >= from && time < to);
  if (index < 0) continue;
  const front = !helper.test(comm!);
  if (!front && foreground > 0) continue;
  const weight = PERIOD / Math.max(1, foreground || running.size);
  const event = /cpu-clock\S*\s+([0-9a-f]+) (.*?) \(([^()]*)\)$/.exec(rest!);
  if (!event) continue;
  const total = totals[index]!;
  let category = classify(event[2]!, event[3]!);
  if (!started.has(tid)) {
    if (!front || comm!.includes("Main") || in_kernel(event[2]!)) started.add(tid);
    else if (category !== PROFILER) category = "starting workers";
  }
  const tier = /-(turbofan|liftoff)$/.exec(event[2]!)?.[1];
  if (tier) total[tier as "turbofan" | "liftoff"] += weight;
  add(total.categories, category, weight);
  add(total.functions, `${plain(event[2]!)} [${category}]`, weight);
  total.unexplained[phase(tid)] -= weight;
  add(threads, comm!, 1);
}

const shares: Record<string, { wall: number; threads: number; share: Record<string, number> }> = {};
// The last run is the warmest. The first has yet to compile its programs.
const chosen = new Map<string, Totals>();
samples.forEach(({ name }, i) => {
  if (samples.findIndex((other) => other.name === name) === i)
    chosen.set(`${name}, first run`, totals[i]!);
  else chosen.set(name, totals[i]!);
});
for (const { name } of samples)
  if (!chosen.has(name)) {
    chosen.set(name, chosen.get(`${name}, first run`)!);
    chosen.delete(`${name}, first run`);
  }
for (const [name, total] of chosen) {
  if (!total.wall) continue;
  // What the profiler itself took would not be there without it.
  const profiler = total.categories.get(PROFILER) ?? 0;
  total.categories.delete(PROFILER);
  total.wall -= profiler;
  const share = (value: number) => `${((100 * value) / total.wall).toFixed(1)}%`;
  const { starting, started } = total.unexplained;
  add(total.categories, "starting workers", starting);
  const rows = [
    ...total.categories,
    ["host kernel", started] as const,
    ["idle: no thread ran", total.idle] as const,
    ["waiting for a busy host", total.waiting] as const,
  ]
    .sort((a, b) => b[1] - a[1])
    .filter(([, value]) => value / total.wall >= 0.005);
  shares[name] = {
    wall: total.wall * 1000,
    threads: total.running / total.wall,
    share: Object.fromEntries(rows.map(([category, value]) => [category, value / total.wall])),
  };
  const gaps = total.gaps.toSorted((a, b) => a - b);
  const long = gaps.filter((gap) => gap > 0.001);
  console.log(
    `\n### ${name}: ${(total.wall * 1000).toFixed(1)} ms, ${(total.running / total.wall).toFixed(2)} threads on average\n`,
  );
  console.log(rows.map(([category, value]) => `- ${share(value)} ${category}`).join("\n"));
  console.log(
    `\n${gaps.length} gaps, median ${((gaps[gaps.length >> 1] ?? 0) * 1e6).toFixed(0)} us, ` +
      `longest ${((gaps.at(-1) ?? 0) * 1e3).toFixed(1)} ms; ${long.length} over 1 ms take ${share(long.reduce((a, b) => a + b, 0))}`,
  );
  const parallel = total.parallel
    .map((value, count) => `${count}: ${share(value ?? 0)}`)
    .filter((_, count) => (total.parallel[count] ?? 0) / total.wall >= 0.01);
  console.log(`Threads of the guest and the page running at once: ${parallel.join(", ")}`);
  console.log(
    `WebAssembly ran for ${share(total.liftoff + total.turbofan)}, ` +
      `${((100 * total.liftoff) / (total.liftoff + total.turbofan || 1)).toFixed(0)}% of it in baseline code`,
  );
  const top = [...total.functions]
    .filter(([symbol]) => !symbol.endsWith(`[${PROFILER}]`))
    .sort((a, b) => b[1] - a[1])
    .slice(0, Number(flags.functions));
  console.log(
    `\n${top.map(([symbol, value]) => `  ${share(value).padStart(6)} ${symbol.slice(0, 110)}`).join("\n")}`,
  );
}
writeFileSync(`${data}.shares.json`, JSON.stringify(shares));
console.error([...threads].sort((a, b) => b[1] - a[1]).slice(0, 12));
