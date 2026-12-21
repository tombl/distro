// SPDX-License-Identifier: MIT

// Linux owns user address spaces. Turn a linked wasm32 image into a module
// whose memory is physical RAM and whose pointers remain *virtual*, including
// on the operand stack between a store address and a call producing its value.
// Only the checks emitted below ever expose a physical address.
import { Cursor, read_header } from "./wasm_binary.ts";

// arch/wasm/include/asm/pgtable.h. Both accesses require presence, user
// permission and young. A write additionally requires the dirty bit.
const READ = 0x4d,
  WRITE = 0x57;
const SHORT_BODY = 64;
const I32 = 0x7f,
  I64 = 0x7e,
  F32 = 0x7d,
  F64 = 0x7c,
  V128 = 0x7b;
const END = 0x0b,
  IF = 0x04,
  ELSE = 0x05,
  VOID = 0x40,
  LOOP = 0x03;
const ADD = 0x6a,
  SUB = 0x6b,
  AND = 0x71,
  OR = 0x72,
  SHR_U = 0x76;
const EQZ = 0x45,
  NE = 0x47,
  LT_U = 0x49,
  GT_U = 0x4b,
  DROP = 0x1a;
const PAGE = 0x10000,
  TASK_SIZE = 0xffff0000;

class Writer {
  #buffer: Uint8Array<ArrayBuffer>;
  #length = 0;

  constructor(size = 128) {
    this.#buffer = new Uint8Array(size);
  }

  get length() {
    return this.#length;
  }

  reset() {
    this.#length = 0;
    return this;
  }

  view() {
    return this.#buffer.subarray(0, this.#length);
  }

  reserve(n: number) {
    if (this.#length + n > this.#buffer.length) {
      const b = new Uint8Array(Math.max(this.#length + n, this.#buffer.length * 2));
      b.set(this.#buffer);
      this.#buffer = b;
    }
  }

  // Most immediates take one byte. Avoid a rest array in the LEB loops.
  byte(v: number) {
    if (this.#length === this.#buffer.length) this.reserve(1);
    this.#buffer[this.#length++] = v;
    return this;
  }

  // A rewritten instruction often follows only a local.get or a constant.
  // Avoid allocating a typed array view for each of these short runs.
  copy(src: Uint8Array, start: number, end: number) {
    const n = end - start;
    if (!n) return this;
    if (n > 12) return this.bytes(src.subarray(start, end));
    this.reserve(n);
    for (let i = start; i < end; i++) this.#buffer[this.#length++] = src[i]!;
    return this;
  }

  op(...values: number[]) {
    this.reserve(values.length);
    for (const v of values) this.#buffer[this.#length++] = v;
    return this;
  }

  bytes(data: Uint8Array) {
    this.reserve(data.length);
    this.#buffer.set(data, this.#length);
    this.#length += data.length;
    return this;
  }

  u32(v: number) {
    while (v >= 128) {
      this.byte(v | 128);
      v >>>= 7;
    }
    return this.byte(v);
  }

  blob(data: Uint8Array) {
    return this.u32(data.length).bytes(data);
  }

  name(s: string) {
    return this.blob(new TextEncoder().encode(s));
  }

  i32(v: number) {
    this.byte(0x41);
    v |= 0;
    while (v < -64 || v >= 64) {
      this.byte(v | 128);
      v >>= 7;
    }
    return this.byte(v & 127);
  }

  get(local: number) {
    return this.byte(0x20).u32(local);
  }
  set(local: number) {
    return this.byte(0x21).u32(local);
  }
  tee(local: number) {
    return this.byte(0x22).u32(local);
  }
  call(fn: number) {
    return this.byte(0x10).u32(fn);
  }
  trap_if() {
    return this.op(IF, VOID, 0, END);
  }
}

// A wasm section encoded as a vector. Helpers are appended, so old type,
// table, data and tag indices keep their values.
class Vector {
  count: number;
  out: Writer;
  constructor(section?: Cursor) {
    this.count = section?.u32() ?? 0;
    this.out = new Writer();
    if (section) this.out.bytes(section.view());
  }
  emit(module: Writer, id: number) {
    if (!this.count) return;
    const count = new Writer().u32(this.count).view();
    const entries = this.out.view();
    module
      .op(id)
      .u32(count.length + entries.length)
      .bytes(count)
      .bytes(entries);
  }
}

interface Access {
  opcode: number;
  sub?: number;
  lane?: number;
  width: number;
  args: number[];
  result?: number;
  write: boolean;
}

function memory_op(w: Writer, op: Access, offset = 0) {
  w.op(op.opcode);
  if (op.sub !== undefined) w.u32(op.sub);
  w.op(Math.log2(op.width)).u32(offset);
  if (op.lane !== undefined) w.op(op.lane);
}

function scalar(opcode: number): Access {
  const n = opcode - 0x28;
  const width = [4, 8, 4, 8, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4, 4, 8, 4, 8, 1, 2, 1, 2, 4][n]!;
  const type = [
    I32,
    I64,
    F32,
    F64,
    I32,
    I32,
    I32,
    I32,
    I64,
    I64,
    I64,
    I64,
    I64,
    I64,
    I32,
    I64,
    F32,
    F64,
    I32,
    I32,
    I64,
    I64,
    I64,
  ][n]!;
  const write = opcode >= 0x36;
  return { opcode, width, args: write ? [type] : [], result: write ? undefined : type, write };
}

function atomic(sub: number): Access {
  const opcode = 0xfe;
  if (sub === 0) return { opcode, sub, width: 4, args: [I32], result: I32, write: false };
  if (sub < 0x10 || sub > 0x4e) throw new Error("unsupported atomic operation");
  // load, store, add, sub, and, or, xor, xchg and cmpxchg share a layout.
  const group = Math.floor((sub - 0x10) / 7);
  const kind = (sub - 0x10) % 7;
  const width = [4, 8, 1, 2, 1, 2, 4][kind]!;
  const type = [I32, I64, I32, I32, I64, I64, I64][kind]!;
  const args = group === 0 ? [] : group === 8 ? [type, type] : [type];
  return { opcode, sub, width, args, result: group === 1 ? undefined : type, write: group !== 0 };
}

function simd(sub: number, lane?: number): Access {
  const width =
    sub < 12
      ? [16, 8, 8, 8, 8, 8, 8, 1, 2, 4, 8, 16][sub]!
      : [1, 2, 4, 8, 1, 2, 4, 8, 4, 8][sub - 84]!;
  const write = sub === 11 || (sub >= 88 && sub <= 91);
  return {
    opcode: 0xfd,
    sub,
    lane,
    width,
    args: write || lane !== undefined ? [V128] : [],
    result: write ? undefined : V128,
    write,
  };
}

interface TransformOptions {
  /** linux.pgd is the address of a contiguous array of 65536 Linux PTEs. */
  flat?: boolean;
  /** linux.tlb points to a private, kernel-invalidated cache for this task. */
  tlb?: boolean;
  /** Emit scalar and SIMD hits at each site. Trades code size for throughput. */
  inline?: boolean;
  /** Checkpoints per Linux poll. Zero disables checks for measurement. */
  poll_interval?: number;
}

class Transformer {
  readonly bytes: Uint8Array;
  readonly sections = new Map<number, Cursor>();
  readonly types: Vector;
  readonly functions: Vector;
  readonly code = new Vector();
  readonly hints = new Vector();
  readonly imports = new Vector();
  readonly params: number[] = [];
  readonly options: TransformOptions;
  readonly helpers = new Map<string | number, number>();
  // Scope encoded instructions to this module. Helper indices are module-local.
  readonly templates = new Map<number, { bytes: Uint8Array; miss: number }>();
  // Reuse the same scratch space for every function. A body is copied
  // into the code section before decoding the next one.
  readonly instructions = new Writer();
  readonly declarations = new Writer();
  readonly initializers = new Writer();
  readonly fault: number;
  readonly first_helper: number;
  readonly start: number | undefined;
  readonly interval: number;
  tick?: number;
  readonly costs: number[] = [];
  image_bytes = 0;
  imported_globals = 0;

  constructor(bytes: Uint8Array, options: TransformOptions) {
    this.options = options;
    this.interval = options.poll_interval ?? 4096;
    if (!Number.isInteger(this.interval) || this.interval < 0 || this.interval > 0x7fffffff) {
      throw new RangeError("invalid poll interval");
    }
    this.bytes = bytes;
    const input = read_header(bytes);
    while (!input.done) {
      const id = input.byte();
      const section = input.span();
      // Omit custom sections: in particular the old names and DWARF would
      // describe pre-transform function indices and instruction offsets.
      if (!id) continue;
      if (id > 13 || id === 5) section.fail("unsupported wasm section");
      this.sections.set(id, section);
    }
    this.types = new Vector(this.sections.get(1));
    this.functions = new Vector(this.sections.get(3));
    const type_section = new Cursor(this.types.out.view());
    const arities: number[] = [];
    for (let i = 0; i < this.types.count; i++) {
      if (type_section.byte() !== 0x60) type_section.fail("unsupported non-function type");
      const count = type_section.u32();
      arities.push(count);
      for (let j = 0; j < count; j++) this.value_type(type_section);
      const results = type_section.u32();
      for (let j = 0; j < results; j++) this.value_type(type_section);
    }
    const func_section = new Cursor(this.functions.out.view());
    for (let i = 0; i < this.functions.count; i++) {
      const signature = func_section.u32();
      this.params.push(arities[signature]!);
    }
    this.start = this.sections.get(8)?.u32();
    this.fault = this.rewrite_imports();
    this.first_helper = this.func(this.fault) + this.functions.count;
  }

  type(params: number[], results: number[]) {
    this.types.out.op(0x60, params.length, ...params, results.length, ...results);
    return this.types.count++;
  }

  // Prepend our globals without disturbing relative indices in the guest.
  get extra_globals() {
    return this.options.tlb ? 2 : 1;
  }

  rewrite_imports() {
    const section = this.sections.get(2);
    if (!section) throw new Error("missing memory import");
    const count = section.u32();
    // pgd is always global 0. Relocatable code may already import globals,
    // so shift all original global references, including those in constants.
    const out = this.imports.out.name("linux").name("pgd").op(3, I32, 0);
    if (this.options.tlb) out.name("linux").name("tlb").op(3, I32, 0);
    let functions = 0,
      memory = false;
    for (let i = 0; i < count; i++) {
      const module = section.text_span();
      const name = section.text_span();
      const kind = section.byte();
      out.name(module).name(name).op(kind);
      if (kind === 0) {
        out.u32(section.u32());
        functions++;
      } else if (
        kind === 2 &&
        !memory &&
        module === "env" &&
        name === "memory" &&
        section.byte() === 3
      ) {
        memory = true;
        this.image_bytes = section.u32() * PAGE;
        section.u32();
        out.op(3, 0).u32(65536); // shared RAM, unrelated to the image's limits
      } else if (kind === 3 && module === "env" && section.byte() === I32) {
        const mutable = section.byte();
        const base = name === "__memory_base" || name === "__table_base";
        if (!((base && mutable === 0) || (name === "__stack_pointer" && mutable === 1))) {
          section.fail("unsupported global import");
        }
        out.op(I32, mutable);
        this.imported_globals++;
      } else section.fail("unsupported import");
    }
    if (!memory) section.fail("expected one shared wasm32 memory");
    out
      .name("linux")
      .name("fault")
      .op(0)
      .u32(this.type([I32, I32], [I32]));
    this.imports.count = count + 1 + this.extra_globals;
    if (this.interval) {
      out.name("linux").name("poll").op(0).u32(this.type([], []));
      this.imports.count++;
    }
    return functions;
  }

  func(index: number) {
    return index < this.fault ? index : index + (this.interval ? 2 : 1);
  }

  helper(
    key: string | number,
    args: number[],
    results: number[],
    locals: number[],
    emit: (w: Writer) => void,
  ) {
    const existing = this.helpers.get(key);
    if (existing !== undefined) return existing;
    const body = new Writer().u32(locals.length);
    for (const type of locals) body.op(1, type);
    // Emit nested helpers first to keep function and code sections in sync.
    emit(body);
    return this.append(key, this.type(args, results), body.op(END).view());
  }

  append(key: string | number, signature: number, bytes: Uint8Array) {
    const index = this.first_helper + this.helpers.size;
    this.helpers.set(key, index);
    this.functions.out.u32(signature);
    this.functions.count++;
    this.code.out.blob(bytes);
    this.code.count++;
    return index;
  }

  // Both layouts expose Linux's actual PTEs. In a two-level layout the
  // four PGD entries point to leaf arrays or Linux's shared zero page.
  lookup(w: Writer, va: number) {
    w.op(0x23, 0);
    if (!this.options.flat) {
      w.get(va).i32(28).op(SHR_U).i32(12).op(AND, ADD, 0xfe, 0x10, 2, 0);
    }
    w.get(va)
      .i32(14)
      .op(SHR_U)
      .i32(this.options.flat ? 0x3fffc : 0xfffc)
      .op(AND, ADD, 0xfe, 0x10, 2, 0);
  }

  // The 8 KiB user_tlb_v2 holds 512 read/write pairs. Keep the page base
  // and displacement separate so a hit needs no tag shift or delta mask.
  // Linux clears the cache on an mm or generation change before resuming.
  slot(w: Writer, va: number) {
    return w.op(0x23, 1).get(va).i32(12).op(SHR_U).i32(0x1ff0).op(AND, ADD);
  }

  refill(write: boolean) {
    const va = 0,
      pa = 1,
      slot = 2;
    const tag = write ? 8 : 0;
    return this.helper("refill" + write, [I32], [I32], [I32, I32], (w) => {
      // Replace on every miss. Leaving a hot translation in a secondary
      // bank can send every access to that page through this helper.
      this.page_table_walk(w, va, pa, write, false);
      w.set(pa);
      this.slot(w, va).set(slot);
      w.get(slot).get(va).i32(-PAGE).op(AND, 0x36, 2, tag);
      w.get(slot)
        .get(pa)
        .get(va)
        .op(SUB, 0x36, 2, tag + 4);
      w.get(pa);
    });
  }

  walk(w: Writer, va: number, pte: number, write: boolean, retry = false) {
    // Resolve pairs directly. A fault during the second walk must restart
    // both walks, even if a signal handler changed the first mapping.
    if (!this.options.tlb || retry) return this.page_table_walk(w, va, pte, write, retry);
    w.op(2, I32, 2, VOID);
    this.probe(w, va, pte, 1, write ? WRITE : READ);
    w.op(0x0c, 1, END).get(va).call(this.refill(write)).op(END);
  }

  page_table_walk(w: Writer, va: number, pte: number, write: boolean, retry: boolean) {
    const mask = write ? WRITE : READ;
    this.lookup(w, va);
    w.tee(pte)
      .i32(mask)
      .op(AND)
      .i32(mask)
      .op(NE, IF, retry ? VOID : I32);
    w.get(va).i32(+write).call(this.fault);
    if (retry) w.op(DROP, 0x0c, 1, END); // restart pair after every possible fault
    else w.op(ELSE);
    w.get(pte)
      .i32(-PAGE)
      .op(AND)
      .get(va)
      .i32(PAGE - 1)
      .op(AND, OR);
    if (!retry) w.op(END);
  }

  // A fault can switch tasks, handle a signal or change either mapping.
  // For two-address operations, retry *both* translations after a fault.
  pair(write1: boolean, write2: boolean) {
    return this.helper("pair" + write1 + write2, [I32, I32], [I32, I32], [I32], (w) => {
      w.op(LOOP, VOID);
      this.walk(w, 0, 2, write1, true);
      this.walk(w, 1, 2, write2, true);
      w.op(0x0f, END, 0);
    });
  }

  // A rare unaligned access can span unrelated frames. Pack exactly the
  // addressed bytes into a vector, without a scratch allocation or extra
  // reads on either side. Stores resolve both pages before touching either.
  split(op: Access) {
    const { opcode, sub, lane, args, width, result, write } = op;
    const first = 1 + args.length,
      second = first + 1,
      value = first + 2;
    const vec = opcode === 0xfd;
    return this.helper(
      `split:${opcode}:${sub}:${lane}`,
      [I32, ...args],
      result ? [result] : [],
      [I32, I32, V128],
      (w) => {
        w.get(0)
          .i32(TASK_SIZE - width)
          .op(GT_U)
          .trap_if();
        w.get(0)
          .get(0)
          .i32(width - 1)
          .op(ADD)
          .call(this.pair(write, write));
        w.i32(width - 1)
          .op(SUB)
          .set(second)
          .set(first);
        if (args.length) {
          w.get(1);
          if (!vec) w.op(0xfd, 0x11 + I32 - args[0]!); // scalar.splat
          w.set(value);
        }
        for (let i = 0; i < width; i++) {
          // Select the first frame until VA+i reaches the next page.
          w.get(first)
            .get(second)
            .get(0)
            .i32(PAGE - 1)
            .op(AND)
            .i32(PAGE - i)
            .op(LT_U, 0x1b);
          w.i32(i)
            .op(ADD)
            .get(value)
            .op(0xfd, write ? 88 : 84, 0, 0, (lane ?? 0) * width + i);
          if (!write) w.set(value);
        }
        if (write) return;
        w.get(value);
        if (!vec) {
          const extract = [0x1b, 0x1d, 0x1f, 0x21][I32 - result!]!;
          w.op(0xfd, extract, 0);
          if (opcode === 0x2e) w.op(0xc1); // i32.load16_s
          if (opcode === 0x32) w.op(0xc3); // i64.load16_s
          if (opcode === 0x34) w.op(0xc4); // i64.load32_s
        } else if (sub! >= 1 && sub! <= 6) {
          const kind = sub! - 1;
          w.op(0xfd).u32(0x87 + (kind >> 1) * 32 + (kind & 1) * 2); // extend_low
        } else if (sub! >= 7 && sub! <= 10) {
          w.op(0xfd, [0x16, 0x19, 0x1b, 0x1d][sub! - 7]!, 0, 0xfd, sub! + 8); // splat
        }
      },
    );
  }

  // One small local function per operation. The imported slow path is
  // deliberately out of the hit path. Arbitrary store values, including
  // side-effecting calls, are evaluated exactly once by the original code.
  access(out: Writer, op: Access, offset: number) {
    const { opcode, sub, lane, width, args, result, write } = op;
    // A scalar opcode and one bit fully describe the helper signature.
    // Reuse the index before constructing argument arrays or an emitter.
    const key =
      sub === undefined
        ? opcode * 2 + Number(!!offset)
        : `access:${opcode}:${sub}:${lane}:${!!offset}`;
    if (offset) out.i32(offset);
    const existing = this.helpers.get(key);
    if (existing !== undefined) {
      out.call(existing);
      return;
    }
    const params = [I32, ...args];
    const imm = params.length;
    if (offset) params.push(I32);
    out.call(
      this.helper(key, params, result ? [result] : [], [I32], (w) => {
        // A memarg's effective address is a 33-bit sum. An explicit i32.add
        // in the original stream still wraps as usual.
        if (offset) w.get(0).get(imm).op(ADD).tee(0).get(imm).op(LT_U).trap_if();
        if (opcode === 0xfe) {
          if (width > 1)
            w.get(0)
              .i32(width - 1)
              .op(AND)
              .trap_if();
        } else if (width > 1) {
          w.get(0)
            .i32(PAGE - 1)
            .op(AND)
            .i32(PAGE - width)
            .op(GT_U, IF, VOID);
          w.get(0);
          if (args.length) w.get(1);
          w.call(this.split(op)).op(0x0f, END);
        }
        this.walk(w, 0, params.length, write);
        for (let i = 0; i < args.length; i++) w.get(i + 1);
        memory_op(w, op);
      }),
    );
  }

  // Clamp a chunk to a page edge. Reverse copies pass a one-past pointer.
  bound(w: Writer, addr: number, backwards: boolean, chunk: number, tmp: number) {
    if (backwards)
      w.get(addr)
        .i32(1)
        .op(SUB)
        .i32(PAGE - 1)
        .op(AND)
        .i32(1)
        .op(ADD);
    else
      w.i32(PAGE)
        .get(addr)
        .i32(PAGE - 1)
        .op(AND, SUB);
    w.tee(tmp).get(chunk).op(LT_U, IF, VOID).get(tmp).set(chunk).op(END);
  }

  bulk(sub: number, segment = 0) {
    const dst = 0,
      src = 1,
      len = 2,
      chunk = 3,
      pte = 4,
      back = 5;
    const copy = sub === 10,
      init = sub === 8;
    return this.helper(`bulk:${sub}:${segment}`, [I32, I32, I32], [], [I32, I32, I32], (w) => {
      const check = (addr: number) => {
        w.get(addr).i32(TASK_SIZE).op(GT_U).trap_if();
        w.get(len).i32(TASK_SIZE).get(addr).op(SUB, GT_U).trap_if();
      };
      check(dst);
      if (copy) check(src);
      if (init) {
        // A zero-length native memory.init at the source end checks the
        // full segment bounds and drop state before any write can occur.
        w.get(src).get(len).op(ADD).get(src).op(LT_U).trap_if();
        w.i32(0).get(src).get(len).op(ADD).i32(0).op(0xfc, 8).u32(segment).op(0);
      }
      w.get(len).op(EQZ, IF, VOID, 0x0f, END);
      const advance = (addr: number, by: number, op = ADD) => w.get(addr).get(by).op(op).set(addr);
      if (copy) {
        // memmove walks backwards for overlapping virtual ranges.
        w.get(dst)
          .get(src)
          .op(GT_U)
          .get(dst)
          .get(src)
          .op(SUB)
          .get(len)
          .op(LT_U, AND)
          .tee(back)
          .op(IF, VOID);
        advance(dst, len);
        advance(src, len);
        w.op(END);
      }
      w.op(LOOP, VOID);
      if (this.tick !== undefined) {
        // Bulk operations are bounded by page edges. Poll directly during
        // a long transfer, while no physical address is live.
        w.get(len)
          .i32(4096)
          .op(GT_U, IF, VOID)
          .call(this.fault + 1)
          .op(ELSE)
          .call(this.tick)
          .op(END);
      }
      w.get(len).set(chunk);
      const bound = (addr: number, backwards: boolean) =>
        this.bound(w, addr, backwards, chunk, pte);
      if (copy) {
        w.get(back).op(IF, VOID);
        bound(dst, true);
        bound(src, true);
        advance(dst, chunk, SUB);
        advance(src, chunk, SUB);
        w.op(ELSE);
      }
      bound(dst, false);
      if (copy) {
        bound(src, false);
        w.op(END);
        w.get(dst).get(src).call(this.pair(true, false));
      } else {
        this.walk(w, dst, pte, true);
        w.get(src);
      }
      w.get(chunk).op(0xfc, sub);
      if (copy) w.op(0);
      if (init) w.u32(segment);
      w.op(0);
      if (copy) w.get(back).op(EQZ, IF, VOID);
      advance(dst, chunk);
      if (copy || init) advance(src, chunk);
      if (copy) w.op(END);
      w.get(len).get(chunk).op(SUB).tee(len).op(0x0d, 0, END);
    });
  }

  // Produce a physical address or branch to the enclosing block's miss
  // handler with no result. This never faults, calls out or changes a PTE.
  // The whole extent (including any memarg offset) must fit on one page.
  probe(w: Writer, va: number, pte: number, extent: number, mask: number, misses?: number[]) {
    if (this.options.tlb) {
      // With the same tag, XOR leaves exactly the page offset. Any tag
      // mismatch sets a high bit. One unsigned compare covers both failure
      // modes. On wasm, a writable user PTE also grants read access.
      const tag = mask & 0x10 ? 8 : 0;
      this.slot(w, va)
        .tee(pte)
        .op(0x28, 2, tag)
        .get(va)
        .op(0x73)
        .i32(PAGE - extent)
        .op(GT_U);
      // Engines that understand branch hints can lay out all hits in a
      // straight line, without a jump over each individual slow path.
      misses?.push(w.length);
      w.op(0x0d, 0);
      w.get(pte)
        .op(0x28, 2, tag + 4)
        .get(va)
        .op(ADD);
      return;
    }
    this.page_probe(w, va, pte, extent, mask);
  }

  page_probe(w: Writer, va: number, pte: number, extent: number, mask: number) {
    this.lookup(w, va);
    w.tee(pte).i32(mask).op(AND).i32(mask).op(NE, 0x0d, 0);
    if (extent > 1) {
      w.get(va)
        .i32(PAGE - 1)
        .op(AND)
        .i32(PAGE - extent)
        .op(GT_U, 0x0d, 0);
    }
    w.get(pte)
      .i32(-PAGE)
      .op(AND)
      .get(va)
      .i32(PAGE - 1)
      .op(AND, OR);
  }

  // Adjacent loop headers can share the innermost check. Only skip a
  // checkpoint if every path reaches that loop without calling out,
  // accessing memory, branching or trapping. Bound the total delay even
  // across a chain of nested headers.
  reaches_loop(input: Cursor, remaining: number) {
    for (let i = 0; i < remaining; i++) {
      const op = input.byte();
      if (op === LOOP) return true;
      if (op === 1) continue;
      if (op === 2 || (op >= 0x20 && op <= 0x22) || op === 0x41 || op === 0x42) input.skip_leb();
      else break;
    }
    return false;
  }

  // Decode instructions, copying runs of untouched bytes verbatim. There is
  // no stack reconstruction: each replacement has the original stack effect.
  body(input: Cursor, index: number, code: Writer) {
    const out = this.instructions.reset();
    const start = input.offset;
    const end = start + input.view().length;
    const arity = this.params[index - this.fault]!;
    const groups = input.u32();
    let pa = arity;
    const local_start = input.offset;
    for (let n = groups; n; n--) {
      pa += input.u32();
      this.value_type(input);
    }
    const short = this.costs[index - this.fault]! <= SHORT_BODY;
    const inline = this.options.inline;
    const local_end = input.offset;
    let from = inline ? local_end : start;
    // Reserve two shared i32 temporaries, plus at most one per value type.
    // Atomic RMWs keep their dedicated helper and alignment checks.
    const misses: number[] = [];
    const values: number[] = [];
    const emit = (w: Writer, op: Access, offset: number) => {
      if (!inline) return this.access(w, op, offset);
      const type = op.args[0];
      if (type && !values.includes(type)) values.push(type);
      const value = type ? pa + 2 + values.indexOf(type) : undefined;
      // Common scalar sites have identical bytes when the two scratch locals
      // and (for stores) the first spill slot coincide. Use six bits for the
      // scalar opcode, ten for the first scratch local, then the memarg.
      const key =
        this.options.tlb &&
        op.sub === undefined &&
        pa < 1024 &&
        offset <= 4096 &&
        (value === undefined || value === pa + 2)
          ? (offset * 1024 + pa) * 64 + op.opcode
          : -1;
      const begin = w.length;
      const cached = key >= 0 && this.templates.get(key);
      if (cached) {
        misses.push(begin + cached.miss);
        w.bytes(cached.bytes);
        return;
      }
      if (value !== undefined) w.set(value);
      // Keep small displacements in the memory instruction. For large
      // constants, probe the effective page instead of systematically missing.
      if (offset > 4096) {
        w.i32(offset).op(ADD).tee(pa).i32(offset).op(LT_U).trap_if();
        offset = 0;
      } else w.set(pa);
      w.op(2, op.result ?? VOID, 2, VOID);
      this.probe(w, pa, pa + 1, offset + op.width, op.write ? WRITE : READ, misses);
      if (value !== undefined) w.get(value);
      memory_op(w, op, offset);
      w.op(0x0c, 1, END).get(pa);
      if (value !== undefined) w.get(value);
      this.access(w, op, offset);
      w.op(END);
      // Keep storage bounded even for modules with many distinct memargs.
      if (key >= 0 && this.templates.size < 16384) {
        this.templates.set(key, {
          bytes: w.view().slice(begin),
          miss: misses[misses.length - 1]! - begin,
        });
      }
    };
    // The caller can charge a short function by its entire byte length.
    // A short function checks before and after any nested call, so recursive
    // cycles and deep returns still poll. Merge the longest unchecked path
    // at joins. A direct short call can overshoot the limit by SHORT_BODY.
    const limit = 128;
    let debt = short ? 0 : limit;
    const joins: number[] = [];
    const branch = (depth: number, cost = debt) => {
      const target = joins.length - 1 - depth;
      if (target >= 0) joins[target] = Math.max(joins[target]!, cost);
    };
    while (!input.done) {
      const at = input.offset;
      const op = input.byte();
      const flush = () => out.copy(this.bytes, from, at);
      if (this.tick !== undefined) {
        const due =
          debt >= limit && !this.reaches_loop(new Cursor(this.bytes, at, end), limit + 16 - debt);
        if (due || (short && op >= 0x10 && op <= 0x15)) {
          flush().call(this.tick);
          from = at;
          debt = 0;
        }
        debt++;
        if (op === 2 || op === LOOP || op === IF || op === 6) {
          joins.push(op === IF ? debt : 0);
          if (op === LOOP) debt = Math.max(debt, limit);
        } else if (op === ELSE) {
          branch(0);
          debt = joins.at(-1)!;
        } else if (op === END || op === 0x18) {
          debt = Math.max(debt, joins.pop() ?? 0);
        } else if (op === 7 || op === 0x19) {
          branch(0);
          debt = limit;
        } else if (op === 0x11 || op === 0x14) {
          debt = limit;
        }
      }
      if (op >= 0x28 && op <= 0x3e) {
        input.u32();
        emit(flush(), scalar(op), input.u32());
      } else if (op === 0x3f) {
        input.u32();
        flush().i32(TASK_SIZE / PAGE);
      } else if (op === 0x40) {
        input.fail("memory.grow is unavailable in userspace; use mmap");
      } else if (op === 0x10 || op === 0x12 || op === 0xd2) {
        const callee = input.u32();
        if (op === 0x10) {
          const cost = this.costs[callee - this.fault] ?? limit;
          debt = short || cost > SHORT_BODY ? limit : debt + cost;
        }
        flush().op(op).u32(this.func(callee));
      } else if (op === 0x23 || op === 0x24) {
        flush()
          .op(op)
          .u32(input.u32() + this.extra_globals);
      } else if (op === 0xfe) {
        const sub = input.u32();
        if (sub === 3) {
          input.byte();
          continue;
        } // fence
        input.u32();
        const offset = input.u32();
        if (sub === 1 || sub === 2) {
          // lld emits an unreachable wait in the once-only initializer.
          // A physical wait elsewhere could outlive the mapping; use futex.
          if (index !== this.start) input.fail("use Linux futex for blocking waits");
          flush().op(0);
        } else this.access(flush(), atomic(sub), offset);
      } else if (op === 0xfd) {
        const sub = input.u32();
        if (sub <= 11 || (sub >= 84 && sub <= 93)) {
          input.u32();
          const offset = input.u32();
          const lane = sub >= 84 && sub < 92 ? input.byte() : undefined;
          emit(flush(), simd(sub, lane), offset);
        } else {
          if (sub === 12 || sub === 13) input.skip(16);
          else if (sub >= 21 && sub <= 34) input.byte();
          else if (sub > 0x113) input.fail("unsupported SIMD instruction");
          continue;
        }
      } else if (op === 0xfc) {
        const sub = input.u32();
        if (sub === 8 || sub === 10 || sub === 11) {
          const segment = sub === 8 ? input.u32() : 0;
          if (sub === 10) input.u32();
          input.u32();
          flush().call(this.bulk(sub, segment));
        } else {
          if (sub === 12 || sub === 14) input.u32();
          if (sub === 9 || (sub >= 12 && sub <= 17)) input.u32();
          else if (sub > 7) input.fail("unsupported extended instruction");
          continue;
        }
      } else {
        if (op === 0x0e) {
          // br_table
          for (let n = input.u32() + 1; n; n--) branch(input.u32());
        } else if (op === 12 || op === 13 || op === 0xd5 || op === 0xd6) {
          branch(input.u32());
        } else if (op === 0x1f) {
          // try_table
          input.skip_leb();
          for (let n = input.u32(); n; n--) {
            if (input.byte() < 2) input.u32();
            branch(input.u32(), limit);
          }
          joins.push(0);
        } else if (op === 0x1c) {
          for (let n = input.u32(); n; n--) this.value_type(input);
        } else if (op === 0x11 || op === 0x13) {
          input.u32();
          input.u32();
        } else if (
          (op >= 2 && op <= 4) ||
          (op >= 6 && op <= 9) ||
          op === 0x14 ||
          op === 0x15 ||
          op === 0x18 ||
          (op >= 0x20 && op <= 0x22) ||
          op === 0x25 ||
          op === 0x26 ||
          op === 0x41 ||
          op === 0x42 ||
          op === 0xd0
        ) {
          input.skip_leb();
        } else if (op === 0x43) input.skip(4);
        else if (op === 0x44) input.skip(8);
        else if (
          !(
            op <= 1 ||
            op === 5 ||
            op === 10 ||
            op === END ||
            op === 15 ||
            (op >= 0x19 && op <= 0x1b) ||
            (op >= 0x45 && op <= 0xc4) ||
            op === 0xd1 ||
            op === 0xd3 ||
            op === 0xd4
          )
        ) {
          input.fail(`unsupported instruction 0x${op.toString(16)}`);
        }
        continue;
      }
      from = input.offset;
    }
    const body = out.bytes(this.bytes.subarray(from, input.offset)).view();
    if (!inline) return code.blob(body);
    const result = this.declarations.reset();
    result
      .u32(groups + 1 + values.length)
      .bytes(this.bytes.subarray(local_start, local_end))
      .op(2, I32);
    for (const type of values) result.op(1, type);
    if (misses.length) {
      // Offsets count from the first byte of the rewritten local declarations.
      const begin = result.length;
      this.hints.count++;
      this.hints.out.u32(this.func(index)).u32(misses.length);
      for (const pc of misses) this.hints.out.u32(begin + pc).op(1, 0);
    }
    return code
      .u32(result.length + body.length)
      .bytes(result.view())
      .bytes(body);
  }

  value_type(input: Cursor) {
    const value = input.byte();
    if (value === 0x63 || value === 0x64) input.skip_leb();
    return value;
  }

  expression(input: Cursor, out: Writer) {
    for (;;) {
      const start = input.offset;
      const op = input.byte();
      if (op === END) {
        out.op(END);
        return;
      }
      if (op === 0x41 || op === 0x42 || op === 0xd0) input.skip_leb();
      else if (op === 0x43) input.skip(4);
      else if (op === 0x44) input.skip(8);
      else if (op === 0xfd && input.u32() === 12) input.skip(16);
      else if (op === 0xd2) {
        out.op(op).u32(this.func(input.u32()));
        continue;
      } else if (op === 0x23) {
        out.op(op).u32(input.u32() + this.extra_globals);
        continue;
      } else if (!(op >= 0x6a && op <= 0x6c) && !(op >= 0x7c && op <= 0x7e))
        input.fail("unsupported constant expression");
      out.bytes(this.bytes.subarray(start, input.offset));
    }
  }

  rewrite_entries(id: number, entry: (input: Cursor, out: Writer, index: number) => void) {
    const result = new Vector();
    const input = this.sections.get(id);
    if (input) {
      const count = input.u32();
      for (let i = 0; i < count; i++) entry(input, result.out, i);
      input.expect_done("section");
      result.count = count;
    }
    return result;
  }

  transform() {
    const globals = this.rewrite_entries(6, (input, out) => {
      const start = input.offset;
      this.value_type(input);
      input.byte();
      out.bytes(this.bytes.subarray(start, input.offset));
      this.expression(input, out);
    });
    if (this.interval) {
      // One counter per instance, shared by all nested activations. Reset
      // before entering the kernel: signal handlers may reenter the module.
      const budget = this.extra_globals + this.imported_globals + globals.count++;
      globals.out.op(I32, 1).i32(this.interval).op(END);
      this.tick = this.helper("tick", [], [], [], (w) => {
        w.op(0x23).u32(budget).i32(1).op(SUB, 0x24).u32(budget);
        w.op(0x23).u32(budget).op(EQZ, IF, VOID);
        w.i32(this.interval)
          .op(0x24)
          .u32(budget)
          .call(this.fault + 1)
          .op(END);
      });
    }
    const exports = this.rewrite_entries(7, (input, out) => {
      const name = input.text_span();
      if (name === "__lowland_init") input.fail("reserved export");
      const kind = input.byte(),
        index = input.u32();
      out
        .name(name)
        .op(kind)
        .u32(kind === 0 ? this.func(index) : kind === 3 ? index + this.extra_globals : index);
    });
    const elements = this.rewrite_entries(9, (input, out) => {
      const flags = input.u32();
      out.u32(flags);
      if ((flags & 3) === 2) out.u32(input.u32());
      if (!(flags & 1)) this.expression(input, out);
      if (flags & 3) {
        const start = input.offset;
        this.value_type(input);
        out.bytes(this.bytes.subarray(start, input.offset));
      }
      const count = input.u32();
      out.u32(count);
      for (let i = 0; i < count; i++) {
        if (flags & 4) this.expression(input, out);
        else out.u32(this.func(input.u32()));
      }
    });
    // Active data must never be applied by the engine at physical offsets.
    // Defer all writes until exec commits the new mm, before its start func.
    const init = this.initializers;
    const data = this.rewrite_entries(11, (input, out, index) => {
      const flags = input.u32();
      if (flags === 2) input.u32();
      let offset = 0;
      if (flags !== 1) {
        if (input.byte() !== 0x41) input.fail("expected constant data offset");
        offset = input.i32() >>> 0;
        init.i32(offset);
        if (input.byte() !== END) input.fail("expected constant data offset");
      }
      const bytes = input.span().view();
      out.op(1).blob(bytes);
      if (flags !== 1) {
        // Preserve instantiation failure before begin_new_exec commits.
        // A high address can otherwise overwrite the new argument mapping.
        if (offset + bytes.length > this.image_bytes)
          input.fail("data lies outside initial memory");
        init.i32(0).i32(bytes.length).call(this.bulk(8, index)).op(0xfc, 9).u32(index);
      }
    });
    if (this.start !== undefined) init.call(this.func(this.start));
    const initializer = this.helper("init", [], [], [], (w) => w.bytes(init.view()));
    exports.out.name("__lowland_init").op(0).u32(initializer);
    exports.count++;

    const section = this.sections.get(10);
    if (section) {
      const bodies = new Cursor(section.view());
      for (let i = bodies.u32(); i; i--) this.costs.push(bodies.span().view().length);
    }
    const functions = this.rewrite_entries(10, (input, out, index) => {
      const body = input.span();
      this.body(body, index + this.fault, out);
    });
    functions.out.bytes(this.code.out.view());
    functions.count += this.code.count;
    const module = new Writer(this.bytes.length).bytes(this.bytes.subarray(0, 8));
    this.types.emit(module, 1);
    this.imports.emit(module, 2);
    this.functions.emit(module, 3);
    for (const id of [4, 13]) {
      const section = this.sections.get(id);
      if (section) module.op(id).blob(section.view());
    }
    globals.emit(module, 6);
    exports.emit(module, 7);
    elements.emit(module, 9);
    if (data.count) module.op(12).blob(new Writer().u32(data.count).view());
    if (this.hints.count) {
      const hints = new Writer().name("metadata.code.branch_hint").u32(this.hints.count);
      module.op(0).blob(hints.bytes(this.hints.out.view()).view());
    }
    // Reserve both large sections at once. Doubling for the last data
    // segment can otherwise leave hundreds of MiB unused on a large image.
    // Each section has one id and two u32 LEBs for length and count.
    module.reserve(functions.out.length + data.out.length + 22);
    functions.emit(module, 10);
    data.emit(module, 11);
    return module.view();
  }
}

/** Transform a linked Lowland user executable. The result can be cached
 * across address spaces. Bind linux.pgd, linux.fault and env.memory when
 * instantiating. Run __lowland_init exactly once per exec, never on clone.
 */
export function transform_user_module(
  bytes: Uint8Array<ArrayBuffer>,
  options: TransformOptions = {},
) {
  if (!WebAssembly.validate(bytes)) throw new WebAssembly.CompileError("invalid user module");
  return new Transformer(bytes, options).transform();
}
