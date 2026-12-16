// SPDX-License-Identifier: MIT

// Opt-in timeline of process creation and exec, for attributing their cost
// to stages (bootMachine({ trace: true })). Every thread of the machine
// appends fixed-size records to one SharedArrayBuffer:
// [time (ms since the epoch), event, id, a, b, c]. The id is the spawn id of
// the worker the record is about (0 for the boot CPU's work and for devices).
// With tracing off, trace() is one null check.

export const TraceEvent = {
  /** A worker asked for a new worker. id: the new one, a: UserMemory kind, b: the asking worker's id. */
  SpawnRequest: 1,
  /** The page received the request. */
  MainReceived: 2,
  /** The page is constructing the Worker. a: 0 begin, 1 end. */
  MainNewWorker: 3,
  /** The worker's global scope was created (its performance.timeOrigin). */
  WorkerOrigin: 4,
  /** The worker's script began to run, after its imports loaded. */
  WorkerEval: 5,
  /** The worker received its init message. a: UserMemory kind. */
  InitReceived: 6,
  /** Copying (COPY) or allocating (exec) the user memory. a: 0 begin, 1 end; b: bytes. */
  UserContext: 7,
  /** Instantiating the kernel. a: 0 begin, 1 end. */
  KernelInstance: 8,
  /** Instantiating the user module. a: 0 begin, 1 end. */
  UserInstance: 9,
  /** The worker reported to the kernel waiting on its spawn. */
  Reported: 10,
  /** An exec successor waiting for its predecessor to leave. a: 0 begin, 1 end. */
  HandoffWait: 11,
  /** The worker entered the kernel. */
  Run: 12,
  /** The kernel entered user code. */
  UserCall: 13,
  /** A syscall. a: number, b: 0 enter, 1 return; c: result. */
  Syscall: 14,
  /** compile_begin: the kernel starts handing over an image. a: size. */
  CompileBegin: 16,
  /** new WebAssembly.Module of the image. a: 0 begin, 1 end; b: bytes. */
  Compile: 17,
  /** exec_prepare (exec in place). a: 0 begin, 1 end. */
  ExecPrepare: 18,
  /** exec_handoff: the successor takes over. */
  ExecHandoff: 19,
  /** The worker ends. */
  Halt: 20,
  /** The page received worker_exit. */
  MainWorkerExit: 21,
  /** A virtio-blk request. id: request sequence, a: 0 begin, 1 end; b: bytes, c: 1 for a write. */
  Block: 22,
  /** Total ms in compile_write (copying the image out of the kernel). a: calls, b: bytes, c: ms. */
  CompileWrite: 23,
  /** The exec cache lookup (compile_cached). a: 0 begin, 1 end; b: the result. */
  CompileCached: 24,
} as const;

const HEADER = 2; // float64 slots holding [next record, next spawn id] as i32s
export const TRACE_RECORD = 6;
let f64: Float64Array<SharedArrayBuffer> | null = null;
let i32: Int32Array<SharedArrayBuffer> | null = null;

export function create_trace(records = 1 << 21): SharedArrayBuffer {
  return new SharedArrayBuffer((HEADER + records * TRACE_RECORD) * 8);
}

/** Starts recording into `buffer` on this thread. */
export function set_trace(buffer: SharedArrayBuffer | null | undefined): void {
  if (!buffer || f64) return;
  f64 = new Float64Array(buffer);
  i32 = new Int32Array(buffer, 0, 4);
}

export function tracing(): boolean {
  return f64 !== null;
}

export const now = (): number => performance.timeOrigin + performance.now();

export function trace(event: number, id: number, a = 0, b = 0, c = 0, time = now()): void {
  if (!f64 || !i32) return;
  const slot = Atomics.add(i32, 0, 1);
  const base = HEADER + slot * TRACE_RECORD;
  if (base + TRACE_RECORD > f64.length) return;
  f64[base] = time;
  f64[base + 1] = event;
  f64[base + 2] = id;
  f64[base + 3] = a;
  f64[base + 4] = b;
  f64[base + 5] = c;
}

export function next_spawn_id(): number {
  return i32 ? Atomics.add(i32, 1, 1) + 1 : 0;
}

/** The records written so far, as [time, event, id, a, b, c] tuples. */
export function read_trace(buffer: SharedArrayBuffer): number[][] {
  const floats = new Float64Array(buffer);
  const ints = new Int32Array(buffer, 0, 4);
  const count = Math.min(Atomics.load(ints, 0), (floats.length - HEADER) / TRACE_RECORD);
  const out: number[][] = [];
  for (let i = 0; i < count; i++) {
    const base = HEADER + i * TRACE_RECORD;
    out.push(Array.from(floats.subarray(base, base + TRACE_RECORD)));
  }
  return out;
}
