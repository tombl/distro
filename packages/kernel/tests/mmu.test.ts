// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { transform_user_module } from "../src/mmu.ts";

const PAGE = 65536;
const RW = 0x5f;
const READ = 0x4d;

function module_bytes(body: string) {
  return new Uint8Array(
    execFileSync("wasm-tools", ["parse"], {
      input: `(module (import "env" "memory" (memory 8 8 shared)) ${body})`,
    }),
  );
}

function compile(body: string) {
  return new WebAssembly.Module(transform_user_module(module_bytes(body)));
}

function ram() {
  const memory = new WebAssembly.Memory({ initial: 18, maximum: 65535, shared: true });
  const bytes = new Uint8Array(memory.buffer);
  const words = new Uint32Array(memory.buffer);
  function bind(
    module: WebAssembly.Module,
    base = 1,
    fault = (va: number, write: number): number => {
      throw new Error(`fault ${va >>> 0} ${write}`);
    },
  ) {
    const pgd = base * PAGE;
    for (let i = 0; i < 4; i++) words[pgd / 4 + i] = pgd + (i + 1) * PAGE;
    const instance = new WebAssembly.Instance(module, {
      env: { memory },
      linux: { pgd, fault, poll() {} },
    });
    return {
      guest: instance.exports as Record<string, Function>,
      map(va: number, pfn: number, flags = RW) {
        words[(pgd + PAGE) / 4 + (va >>> 16)] = pfn * PAGE + flags;
      },
    };
  }
  return { memory, bytes, words, bind };
}

test("exec applies active data in order and runs start once per mm, independently of clone", () => {
  const module = compile(`
    (data (i32.const 65534) "abcdef")
    (data (i32.const 65535) "XYZ")
    (global $g (export "g") (mut i32) (i32.const 12))
    (func $start
      i32.const 0 i32.const 0 i32.load i32.const 1 i32.add i32.store
      global.get $g i32.const 1 i32.add global.set $g)
    (start $start)
    (func (export "load") (param i32) (result i32) local.get 0 i32.load)
    (func (export "size") (result i32) memory.size)
  `);
  const { bind, words, bytes } = ram();
  const a = bind(module);
  const b = bind(module, 6);
  a.map(0, 15);
  a.map(PAGE, 11);
  b.map(0, 14);
  b.map(PAGE, 12);
  assert.ok(bytes.subarray(0, PAGE).every((x) => !x));
  assert.equal(a.guest.load!(0), 0);
  a.guest.__lowland_init!();
  assert.equal(a.guest.load!(0), 1);
  assert.equal(a.guest.load!(PAGE - 2), 0x5a595861);
  assert.equal(a.guest.load!(PAGE + 2), 0x6665);
  assert.equal((a.guest.g as unknown as WebAssembly.Global).value, 13);
  assert.equal(b.guest.load!(0), 0);
  assert.equal(b.guest.size!(), 65535);
  const child = bind(module);
  assert.equal(child.guest.load!(0), 1);
  assert.equal(words[0], 0);
});

test("nonidentity mappings, aliases, dirty and young faults, COW and non-wrapping memargs", () => {
  const module = compile(`
    (func (export "load") (param i32) (result i32) local.get 0 i32.load)
    (func (export "offset") (param i32) (result i32) local.get 0 i32.load offset=16)
    (func (export "wrap") (param i32) (result i32) local.get 0 i32.const 16 i32.add i32.load)
    (func (export "store") (param i32 i32) local.get 0 local.get 1 i32.store)
  `);
  const { bind, words } = ram();
  const faults: number[][] = [];
  const va = 0xc0010000;
  const { guest, map } = bind(module, 1, (addr, write) => {
    faults.push([addr >>> 0, write]);
    assert.equal(addr >>> 0, va);
    const pfn = write ? 12 : 11;
    map(va, pfn, write ? RW : READ);
    return pfn * PAGE;
  });
  map(0, 11);
  map(va, 11, READ & ~4);
  guest.store!(0, 55);
  assert.equal(guest.load!(va), 55);
  guest.store!(va, 88);
  assert.equal(guest.load!(va), 88);
  assert.equal(guest.load!(0), 55);
  assert.equal(guest.wrap!(-16), 55);
  assert.throws(() => guest.offset!(-16), WebAssembly.RuntimeError);
  map(va, 11, RW & ~2);
  guest.store!(va, 77);
  assert.equal(words[(12 * PAGE) / 4], 77);
  assert.deepEqual(faults, [
    [va, 0],
    [va, 1],
    [va, 1],
  ]);
});

test("a fault on a second page invalidates the first translation without replaying operands", () => {
  const module = compile(`
    (global $count (mut i32) (i32.const 0))
    (func $value (result i64)
      global.get $count i32.const 1 i32.add global.set $count
      i64.const 0x1122334455667788)
    (func (export "store") i32.const 65533 call $value i64.store)
    (func (export "load") (result i64) i32.const 65533 i64.load)
    (func (export "count") (result i32) global.get $count)
    (func (export "signed") (result i32) i32.const 65535 i32.load16_s)
  `);
  const { bind, bytes } = ram();
  const { guest, map } = bind(module, 1, (va, write) => {
    assert.equal(va, PAGE + 4);
    assert.equal(write, 1);
    map(0, 15);
    map(PAGE, 12);
    return 12 * PAGE + 4;
  });
  map(0, 11);
  guest.store!();
  assert.equal(guest.count!(), 1);
  assert.equal(guest.load!(), 0x1122334455667788n);
  assert.equal(bytes[12 * PAGE - 1], 0);
  assert.deepEqual([...bytes.slice(16 * PAGE - 3, 16 * PAGE)], [0x88, 0x77, 0x66]);
  bytes[12 * PAGE] = 0xff;
  assert.equal(guest.signed!(), -154);
});

test("bulk operations split at both ends, preserve overlap, and check dropped segments", () => {
  const module = compile(`
    (data $data "abcde")
    (func (export "copy") (param i32 i32 i32) local.get 0 local.get 1 local.get 2 memory.copy)
    (func (export "fill") (param i32 i32 i32) local.get 0 local.get 1 local.get 2 memory.fill)
    (func (export "init") (param i32 i32 i32) local.get 0 local.get 1 local.get 2 memory.init $data)
    (func (export "drop") data.drop $data)
  `);
  const { bind, bytes } = ram();
  const { guest, map } = bind(module);
  const frames = [13, 11, 15, 12];
  const expected = new Uint8Array(4 * PAGE);
  frames.forEach((pfn, i) => {
    map(i * PAGE, pfn);
    for (let j = 0; j < PAGE; j++)
      bytes[pfn * PAGE + j] = expected[i * PAGE + j] = (j + i * 13) % 251;
  });
  function check() {
    for (const [i, pfn] of frames.entries()) {
      assert.deepEqual(
        bytes.subarray(pfn * PAGE, (pfn + 1) * PAGE),
        expected.subarray(i * PAGE, (i + 1) * PAGE),
      );
    }
  }
  for (const [dst, src, len] of [
    [5, 2, PAGE * 3],
    [1, 7, PAGE * 3],
    [PAGE, 9, PAGE * 2],
    [PAGE + 1, PAGE - 1, 3],
  ] as const) {
    guest.copy!(dst, src, len);
    expected.copyWithin(dst, src, src + len);
    check();
  }
  guest.fill!(PAGE - 1, 0xb5, PAGE + 2);
  expected.fill(0xb5, PAGE - 1, PAGE * 2 + 1);
  guest.init!(PAGE - 2, 0, 5);
  expected.set([97, 98, 99, 100, 101], PAGE - 2);
  check();
  assert.throws(() => guest.init!(PAGE - 2, 1, 5), WebAssembly.RuntimeError);
  assert.throws(() => guest.init!(PAGE - 2, -1, 2), WebAssembly.RuntimeError);
  guest.drop!();
  guest.init!(0xffff0000, 0, 0);
  assert.throws(() => guest.init!(PAGE - 2, 0, 1), WebAssembly.RuntimeError);
  assert.throws(() => guest.fill!(0xfffeffff, 0, 2), WebAssembly.RuntimeError);
  guest.copy!(0xffff0000, 0xffff0000, 0);
  check();
});

test("atomic RMWs preserve alignment traps and resolve aliases", () => {
  const module = compile(`
    (func (export "add") (param i32) (result i64) local.get 0 i64.const 5 i64.atomic.rmw.add)
    (func (export "cas") (param i32) (result i32) local.get 0 i32.const 5 i32.const 29 i32.atomic.rmw8.cmpxchg_u)
  `);
  const { bind, words } = ram();
  const { guest, map } = bind(module);
  map(PAGE, 12);
  map(0, 12);
  assert.equal(guest.add!(0), 0n);
  assert.equal(guest.cas!(PAGE), 5);
  assert.equal(words[(12 * PAGE) / 4], 29);
  assert.throws(() => guest.add!(PAGE - 1), WebAssembly.RuntimeError);
  assert.throws(() => guest.add!(2 * PAGE + 1), WebAssembly.RuntimeError);
});

test("raw memory growth and blocking physical waits are rejected", () => {
  assert.throws(() => compile("(func i32.const 0 memory.grow drop)"), /memory.grow/);
  assert.throws(
    () => compile("(func i32.const 0 i32.const 0 i64.const -1 memory.atomic.wait32 drop)"),
    /futex/,
  );
});

test("scalar and SIMD split operations agree byte-for-byte with native Wasm instructions", () => {
  // Store each result back to memory so floats, signed narrow loads and lane
  // operations can all be compared without crossing the JS scalar ABI.
  const load_ops = [
    "i32.load",
    "i32.load16_s",
    "i32.load16_u",
    "i64.load",
    "i64.load16_s",
    "i64.load16_u",
    "i64.load32_s",
    "i64.load32_u",
    "f32.load",
    "f64.load",
    "v128.load",
    "v128.load8x8_s",
    "v128.load8x8_u",
    "v128.load16x4_s",
    "v128.load16x4_u",
    "v128.load32x2_s",
    "v128.load32x2_u",
    "v128.load16_splat",
    "v128.load32_splat",
    "v128.load64_splat",
    "v128.load32_zero",
    "v128.load64_zero",
    "v128.load16_lane 6",
    "v128.load32_lane 3",
    "v128.load64_lane 1",
  ];
  const store_ops = [
    "i32.store",
    "i32.store16",
    "i64.store",
    "i64.store16",
    "i64.store32",
    "f32.store",
    "f64.store",
    "v128.store",
    "v128.store16_lane 7",
    "v128.store32_lane 2",
    "v128.store64_lane 1",
  ];
  const wat = module_bytes(
    [
      ...load_ops.map(
        (op, i) => `
      (func (export "load${i}") (param i32)
        i32.const 0 local.get 0 ${op.includes("lane") ? "i32.const 64 v128.load" : ""}
        ${op} ${op.split(".")[0]}.store)`,
      ),
      ...store_ops.map(
        (op, i) => `
      (func (export "store${i}") (param i32)
        local.get 0 i32.const 64 ${op.split(".")[0]}.load ${op})`,
      ),
    ].join("\n"),
  );
  const memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true });
  const expected = new Uint8Array(memory.buffer);
  const direct = new WebAssembly.Instance(new WebAssembly.Module(wat), { env: { memory } })
    .exports as Record<string, Function>;
  for (const inline of [false, true]) {
    const { bind, bytes } = ram();
    const { guest, map } = bind(new WebAssembly.Module(transform_user_module(wat, { inline })));
    map(0, 14);
    map(PAGE, 12);
    for (let j = 0; j < 2 * PAGE; j++) expected[j] = (j * 79 + 241) & 255;
    bytes.set(expected.subarray(0, PAGE), 14 * PAGE);
    bytes.set(expected.subarray(PAGE, 2 * PAGE), 12 * PAGE);
    for (const key of Object.keys(direct)) {
      for (let gap = 1; gap <= 16; gap++) {
        direct[key]!(PAGE - gap);
        guest[key]!(PAGE - gap);
        const label = key + " gap=" + gap;
        assert.deepEqual(bytes.slice(14 * PAGE, 14 * PAGE + 16), expected.slice(0, 16), label);
        assert.deepEqual(
          bytes.slice(15 * PAGE - 16, 15 * PAGE),
          expected.slice(PAGE - 16, PAGE),
          label,
        );
        assert.deepEqual(
          bytes.slice(12 * PAGE, 12 * PAGE + 16),
          expected.slice(PAGE, PAGE + 16),
          label,
        );
      }
    }
  }
});

test("a contiguous Linux leaf array covers high addresses with one lookup", () => {
  const module = new WebAssembly.Module(
    transform_user_module(
      module_bytes(`
    (func (export "load") (param i32) (result i32) local.get 0 i32.load)
  `),
      { flat: true },
    ),
  );
  const { bind, words } = ram();
  const { guest } = bind(module);
  words[PAGE / 4 + 0xfffe] = 12 * PAGE + READ;
  words[(12 * PAGE) / 4 + 10] = 57;
  assert.equal(guest.load!(0xfffe0028), 57);
});

test("poll budget spans recursion, loop backedges and skipped straight-line checks", () => {
  const wasm = module_bytes(`
    (func (export "spin") loop br 0 end)
    (func $recurse (export "recurse") (param i32)
      local.get 0 if local.get 0 i32.const 1 i32.sub call $recurse end)
    (func (export "straight") ${"nop ".repeat(2048)})
    (func (export "skipped")
      ${("block br 0 " + "nop ".repeat(128) + "end ").repeat(1024)})
  `);
  const { memory } = ram();
  const stop = new Error("interrupt");
  let polls = 0;
  const module = new WebAssembly.Module(transform_user_module(wasm, { poll_interval: 4 }));
  const guest = new WebAssembly.Instance(module, {
    env: { memory },
    linux: {
      pgd: PAGE,
      fault() {
        throw new Error("unexpected fault");
      },
      poll() {
        polls++;
        if (polls === 3) throw stop;
      },
    },
  }).exports as Record<string, Function>;
  for (const method of ["spin", "recurse", "straight", "skipped"]) {
    polls = 0;
    assert.throws(() => guest[method]!(256), stop);
  }
  const control = new WebAssembly.Module(transform_user_module(wasm, { poll_interval: 0 }));
  assert.ok(!WebAssembly.Module.imports(control).some((x) => x.name === "poll"));
});

test("a poll suspended under a pending store never retains a physical pointer", () => {
  const module = new WebAssembly.Module(
    transform_user_module(
      module_bytes(`
    (func $value (result i32) i32.const 123)
    (func (export "store") i32.const 0 call $value i32.store)
  `),
      { poll_interval: 2 },
    ),
  );
  const { memory, words } = ram();
  const leaf = 2 * PAGE;
  words[PAGE / 4] = leaf;
  words[leaf / 4] = 8 * PAGE + RW;
  const guest = new WebAssembly.Instance(module, {
    env: { memory },
    linux: {
      pgd: PAGE,
      fault() {
        throw new Error("unexpected fault");
      },
      poll() {
        words[leaf / 4] = 10 * PAGE + RW;
      },
    },
  }).exports as Record<string, Function>;
  guest.store!();
  assert.equal(words[(8 * PAGE) / 4], 0);
  assert.equal(words[(10 * PAGE) / 4], 123);
});

test("active segments are bounded by the initial image before exec commits", () => {
  compile('(data (i32.const 524288) "")');
  assert.throws(() => compile('(data (i32.const 524288) "x")'), /outside initial memory/);
  assert.throws(() => compile('(data (i32.const -1) "x")'), /outside initial memory/);
  assert.throws(() => compile('(data (i32.const 524287) "xx")'), /outside initial memory/);
});

test("separate accesses cannot fault on skipped writes or reuse addresses across calls", () => {
  const source = module_bytes(`
    (import "linux" "change" (func $change))
    (func (export "next") (param i32) (result i32) (local i32)
      block
        local.get 0 i32.load offset=4 local.tee 1
        local.get 0 i32.load offset=8 i32.eq br_if 0
        local.get 0 local.get 1 i32.const 1 i32.add i32.store offset=4
      end
      local.get 1)
    (func (export "sum") (param i32) (result i32)
      local.get 0 i32.load local.get 0 i32.load offset=4 i32.add
      call $change local.get 0 i32.load offset=8 i32.add)
  `);
  const grouped = transform_user_module(source, { inline: true });
  const { memory, words } = ram();
  words[PAGE / 4] = 2 * PAGE;
  const leaf = (2 * PAGE) / 4,
    a = (11 * PAGE) / 4,
    b = (13 * PAGE) / 4;
  words[leaf] = 11 * PAGE + RW;
  words[leaf + 1] = 13 * PAGE + RW;
  const guest = new WebAssembly.Instance(new WebAssembly.Module(grouped), {
    env: { memory },
    linux: {
      pgd: PAGE,
      poll() {},
      fault() {
        throw new Error("unexpected fault");
      },
      change() {
        words[leaf] = 13 * PAGE + RW;
      },
    },
  }).exports as Record<string, Function>;
  words[a + 1] = 7;
  words[a + 2] = 9;
  assert.equal(guest.next!(0), 7);
  assert.equal(words[a + 1], 8);
  words[a + PAGE / 4 - 1] = 11;
  words[b] = 17;
  assert.equal(guest.next!(PAGE - 8), 11);
  assert.equal(words[a + PAGE / 4 - 1], 12);
  words[leaf] = 11 * PAGE + READ;
  words[a + 1] = 9;
  assert.equal(guest.next!(0), 9);
  words[a] = 5;
  words[b + 2] = 15;
  assert.equal(guest.sum!(0), 29);
});

test("the normal transformer preserves functions regardless of scan names", () => {
  const module = compile(
    '(func (export "__lowland_strlen") (param i32) (result i32) i32.const 123)',
  );
  assert.equal(ram().bind(module).guest.__lowland_strlen!(0), 123);
});

test("PIC globals keep their indices relative to the new PGD and poll counter", () => {
  const module = compile(`
    (import "env" "__memory_base" (global $base i32))
    (import "env" "__table_base" (global $table i32))
    (import "env" "__stack_pointer" (global $stack (mut i32)))
    (global $local (export "local") i32 (global.get $base))
    (func (export "go") (result i32)
      global.get $base global.get $table i32.add global.set $stack
      global.get $local global.get $stack i32.add)
  `);
  const { memory } = ram();
  const stack = new WebAssembly.Global({ value: "i32", mutable: true }, 0);
  const guest = new WebAssembly.Instance(module, {
    env: { memory, __memory_base: 100, __table_base: 15, __stack_pointer: stack },
    linux: {
      pgd: PAGE,
      poll() {},
      fault() {
        throw new Error("unexpected fault");
      },
    },
  }).exports;
  assert.equal((guest.go as Function)(), 215);
  assert.equal(stack.value, 115);
  assert.equal((guest.local as WebAssembly.Global).value, 100);
  for (const [name, type] of [
    ["__stack_pointer", "i32"],
    ["__memory_base", "(mut i32)"],
    ["other", "i32"],
  ]) {
    assert.throws(
      () => compile(`(import "env" "${name}" (global ${type}))`),
      /unsupported global import/,
    );
  }
});

test("inline accesses preserve skipped writes, changed bases and offset traps", () => {
  const wasm = module_bytes(`
    (func (export "next") (param i32) (result i32) (local i32)
      nop
      block
        local.get 0 i32.load local.tee 1
        local.get 0 i32.load offset=4 i32.eq br_if 0
        local.get 0 local.get 1 i32.const 1 i32.add i32.store
      end local.get 1)
    (func (export "rebase") (param i32 i32) (result i32)
      local.get 1 local.set 0
      local.get 0 i32.load local.get 0 i32.load offset=4 i32.add)
    (func (export "load") (param i32) (result i32) local.get 0 i32.load offset=4)
    (func (export "large") (param i32) (result i32) local.get 0 i32.load offset=65536)
  `);
  const { words, bind } = ram();
  const { guest, map } = bind(
    new WebAssembly.Module(transform_user_module(wasm, { inline: true })),
  );
  const a = (10 * PAGE) / 4,
    b = (13 * PAGE) / 4;
  map(0, 10, READ);
  map(PAGE, 13);
  words[a] = words[a + 1] = 7;
  words[b] = 9;
  words[b + 1] = 20;
  assert.equal(guest.next!(0), 7);
  assert.equal(guest.next!(PAGE), 9);
  assert.equal(words[b], 10);
  assert.equal(guest.rebase!(0, PAGE), 30);
  assert.equal(guest.load!(PAGE - 4), 10);
  assert.equal(guest.large!(0), 10);
  assert.throws(() => guest.load!(-4), WebAssembly.RuntimeError);
  assert.throws(() => guest.large!(-65536), WebAssembly.RuntimeError);
});

test("inline accesses stop before a poll that retargets the page", () => {
  const wasm = module_bytes(`
    (func (export "sum") (param i32) (result i32)
      ${"nop ".repeat(123)}
      local.get 0 i32.load i32.const 1 i32.add
      local.get 0 i32.load offset=4 i32.add)
  `);
  const module = new WebAssembly.Module(
    transform_user_module(wasm, { flat: true, inline: true, poll_interval: 1 }),
  );
  const { memory, words } = ram();
  words[(10 * PAGE) / 4] = 7;
  words[(13 * PAGE) / 4 + 1] = 11;
  let polls = 0;
  const guest = new WebAssembly.Instance(module, {
    env: { memory },
    linux: {
      pgd: PAGE,
      fault() {
        throw new Error("unexpected fault");
      },
      poll() {
        words[PAGE / 4] = (++polls === 1 ? 10 : 13) * PAGE + RW;
      },
    },
  }).exports as Record<string, Function>;
  assert.equal(guest.sum!(0), 19);
  assert.equal(polls, 2);
});

for (const inline of [false, true]) {
  test(`private TLB separates access rights, tags and split operations (inline=${inline})`, () => {
    const module = new WebAssembly.Module(
      transform_user_module(
        module_bytes(`
          (func (export "read") (param i32) (result i32) local.get 0 i32.load)
          (func (export "write") (param i32 i32) local.get 0 local.get 1 i32.store)
          (func (export "next") (param i32) (result i32) local.get 0 i32.load offset=4)
        `),
        { tlb: true, inline },
      ),
    );
    const { memory, words } = ram();
    const pgd = PAGE,
      tlb = 6 * PAGE;
    const flush = () => {
      words.fill(0, tlb / 4, tlb / 4 + 2048);
      words[tlb / 4] = words[tlb / 4 + 2] = PAGE;
    };
    flush();
    words[pgd / 4] = 2 * PAGE;
    const ptes = (2 * PAGE) / 4;
    words[ptes] = 10 * PAGE + READ;
    words[ptes + 1] = 13 * PAGE + RW;
    words[ptes + 256] = 12 * PAGE + RW;
    words[ptes + 1024] = 14 * PAGE + RW;
    words[(10 * PAGE) / 4] = 7;
    words[(13 * PAGE) / 4] = 0x1234;
    words[(12 * PAGE) / 4] = 17;
    words[(14 * PAGE) / 4] = 11;
    let faults = 0;
    const guest = new WebAssembly.Instance(module, {
      env: { memory },
      linux: {
        pgd,
        tlb,
        poll() {},
        fault(va: number, write: number) {
          assert.equal(va, 0);
          assert.equal(write, 1);
          ++faults;
          // COW: Linux revokes the old read translation before the store resumes.
          words[ptes] = 16 * PAGE + RW;
          flush();
          return 16 * PAGE;
        },
      },
    }).exports as Record<string, Function>;
    assert.equal(guest.read!(0), 7);
    assert.equal(guest.read!(1024 * PAGE), 11);
    const primary = tlb / 4;
    const upper = primary + 256 * 4;
    assert.equal(words[primary], 1024 * PAGE);
    // A cold conflict must not leave a hot page stuck on the refill path.
    assert.equal(guest.read!(0), 7);
    assert.equal(words[primary], 0);
    assert.equal(words[primary + 1], 10 * PAGE);
    // The upper half is independently usable, including across conflicts.
    assert.equal(guest.read!(256 * PAGE), 17);
    assert.equal(words[upper], 256 * PAGE);
    for (let i = 0; i < 4; i++) {
      assert.equal(guest.read!(1024 * PAGE), 11);
      assert.equal(guest.read!(0), 7);
      assert.equal(words[primary], 0);
      assert.equal(words[upper], 256 * PAGE);
    }
    guest.write!(0, 99);
    assert.equal(words[upper], 0, "COW must revoke the entire cache");
    assert.equal(faults, 1);
    assert.equal(guest.read!(0), 99);
    assert.equal(words[(10 * PAGE) / 4], 7);
    // Last two bytes and a nonzero memarg cross into an unrelated frame.
    guest.write!(PAGE - 2, 0x5678abcd);
    assert.equal(guest.next!(PAGE - 6), 0x5678abcd);
    assert.equal(words[(13 * PAGE) / 4], 0x5678);
    assert.equal(words[(17 * PAGE) / 4], 0);
    assert.throws(() => guest.next!(-3), WebAssembly.RuntimeError);
  });
}

test("nested loops coalesce polls only across a bounded local prelude", () => {
  const wasm = module_bytes(`
    (func (export "nested") (param i32) (local i32)
      loop
        local.get 0 local.set 1
        loop
          local.get 1 i32.const 1 i32.sub local.tee 0 br_if 1
        end
      end)
    (func (export "chain") ${"loop ".repeat(96)} nop ${"end ".repeat(96)})
  `);
  const module = new WebAssembly.Module(transform_user_module(wasm, { poll_interval: 1 }));
  let polls = 0;
  const { memory } = ram();
  const guest = new WebAssembly.Instance(module, {
    env: { memory },
    linux: {
      pgd: PAGE,
      fault() {
        throw new Error("unexpected fault");
      },
      poll() {
        polls++;
      },
    },
  }).exports as Record<string, Function>;
  guest.nested!(11);
  assert.equal(polls, 11);
  polls = 0;
  guest.chain!();
  assert.ok(polls >= 6);
});

test("a byte through a field selects the correct frame and never replays stores", () => {
  const source = module_bytes(`
    (func (export "get") (param i32) (result i32) (local i32)
      local.get 0 i32.load local.set 1
      local.get 0 local.get 1 i32.const 1 i32.add i32.store
      local.get 1 i32.load8_s)
    (func (export "offset") (param i32) (result i32)
      local.get 0 i32.load offset=4 drop
      local.get 0 i32.load i32.load8_u offset=1)
  `);
  for (const inline of [false, true]) {
    const { words, bytes, bind } = ram();
    const a = 10 * PAGE;
    let faults = 0;
    const { guest, map } = bind(
      new WebAssembly.Module(transform_user_module(source, { inline })),
      1,
      (va, write) => {
        assert.equal(va, PAGE);
        assert.equal(write, 0);
        assert.equal(words[a / 4], PAGE + 1);
        faults++;
        return 13 * PAGE;
      },
    );
    map(0, 10);
    bytes[a + PAGE - 1] = 255;
    bytes[13 * PAGE] = 43;
    words[a / 4] = PAGE - 1;
    assert.equal(guest.get!(0), -1);
    assert.equal(guest.get!(0), 43);
    assert.equal(faults, 1);
    assert.equal(words[a / 4], PAGE + 1);
    map(PAGE, 13);
    words[a / 4] = PAGE - 1;
    assert.equal(guest.offset!(0), 43);
    words[a / 4] = 0xffffffff;
    assert.throws(() => guest.offset!(0), WebAssembly.RuntimeError);
  }
});

test("a cleared cache misses for page zero, a colliding VPN and the reserved top page", () => {
  const module = new WebAssembly.Module(
    transform_user_module(
      module_bytes(`
        (func (export "read") (param i32) (result i32) local.get 0 i32.load8_u)
        (func (export "write") (param i32) local.get 0 i32.const 71 i32.store8)
      `),
      { tlb: true, inline: true },
    ),
  );
  const { memory, words } = ram();
  const pgd = PAGE,
    tlb = 6 * PAGE;
  for (let i = 0; i < 4; i++) words[pgd / 4 + i] = (2 + i) * PAGE;
  const guest = new WebAssembly.Instance(module, {
    env: { memory },
    linux: {
      pgd,
      tlb,
      poll() {},
      fault(addr: number, write: number) {
        throw new Error("Linux fault " + (addr >>> 0) + " " + write);
      },
    },
  }).exports as Record<string, Function>;
  for (const addr of [0, 1, PAGE, 512 * PAGE, 0xffff0000, 0xffffffff]) {
    words.fill(0, tlb / 4, tlb / 4 + 2048);
    words[tlb / 4] = words[tlb / 4 + 2] = PAGE;
    assert.throws(() => guest.read!(addr), { message: "Linux fault " + addr + " 0" });
    assert.throws(() => guest.write!(addr), { message: "Linux fault " + addr + " 1" });
  }

  // Fill previously empty slots 0 and 1, then access the addresses their
  // empty tags named. Both must still fault after replacement.
  words[(2 * PAGE) / 4 + 512] = 11 * PAGE + RW;
  words[(2 * PAGE) / 4 + 513] = 13 * PAGE + RW;
  for (const vpn of [512, 513]) {
    guest.write!(vpn * PAGE);
    assert.equal(guest.read!(vpn * PAGE), 71);
  }
  for (const addr of [0, PAGE]) {
    assert.throws(() => guest.read!(addr), { message: "Linux fault " + addr + " 0" });
    assert.throws(() => guest.write!(addr), { message: "Linux fault " + addr + " 1" });
  }
});

test("branch hints identify only emitted TLB misses after rewriting locals and imports", () => {
  const source = module_bytes(
    `(func (param i32) local.get 0 if nop end)
     (func (param i32) (local i64)
       local.get 0 i32.load drop
       local.get 0 i64.const 1 i64.store)
     (func (param i32) (local i64)
       ${"nop ".repeat(151)}local.get 0 i32.load drop
       local.get 0 i64.const 2 i64.store
       local.get 0 i32.const 3 i32.store)
     (func (param i32)
       ${"nop ".repeat(130)}local.get 0 i32.load8_u drop)`,
  );
  const name = "metadata.code.branch_hint";
  for (const poll_interval of [0, 8]) {
    const code = transform_user_module(source, { inline: true, tlb: true, poll_interval });
    assert.equal(WebAssembly.Module.customSections(new WebAssembly.Module(code), name).length, 1);
    // wasm-tools resolves each metadata offset back to its instruction.
    const wat = execFileSync("wasm-tools", ["print"], { input: code, encoding: "utf8" });
    assert.equal(
      wat.match(/i32\.gt_u\s+\(@metadata\.code\.branch_hint "\\00"\)\s+br_if 0/g)?.length,
      6,
    );
  }
  const no_hits = new WebAssembly.Module(transform_user_module(source, { tlb: true }));
  assert.equal(WebAssembly.Module.customSections(no_hits, name).length, 0);
});

test("repeated scalar sites preserve memargs and spill types across bodies", () => {
  const source = module_bytes(`
    (func (export "first") (param i32 i32)
      local.get 0 local.get 1 i32.store offset=4)
    (func (export "second") (param i32 i32)
      local.get 0 i64.const 0 i64.store offset=16
      local.get 0 local.get 1 i32.store offset=4)
    (func (export "third") (param i32 i32)
      local.get 0 local.get 1 i32.store offset=4
      local.get 0 local.get 1 i32.store offset=4096)
    (func (export "fourth") (param i32 i32) (local i32)
      local.get 0 local.get 1 i32.store offset=4)
  `);
  const { memory, words } = ram();
  const tlb = 6 * PAGE;
  const va = PAGE;
  const pa = 12 * PAGE;
  const slot = (tlb + 16 + 8) / 4;
  words[slot] = va;
  words[slot + 1] = pa - va;
  const mod = new WebAssembly.Module(transform_user_module(source, { inline: true, tlb: true }));
  const instance = new WebAssembly.Instance(mod, {
    env: { memory },
    linux: {
      pgd: PAGE,
      tlb,
      fault() {
        throw new Error("unexpected miss");
      },
      poll() {},
    },
  });
  const guest = instance.exports as Record<string, Function>;
  for (const [index, name] of ["first", "second", "third", "fourth"].entries()) {
    guest[name]!(va, index + 1);
    assert.equal(words[pa / 4 + 1], index + 1);
  }
  assert.equal(words[(pa + 4096) / 4], 3);
});
