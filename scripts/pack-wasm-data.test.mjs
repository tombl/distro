// SPDX-License-Identifier: MIT
// node --test scripts/pack-wasm-data.test.mjs
// LOWLAND_PACK_SAMPLES=a.wasm:b.wasm also checks real linked executables.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAX_EXTENTS, NAME, PAGE, pack, sections } from "./pack-wasm-data.mjs";

const FLAG = 0x40000 - 4;

// The shape LLD emits for a shared imported memory, plus a .tdata-like
// passive segment the start function never touches.
function lld_like({ active = false, extra = "" } = {}) {
  const wat = `(module
    (import "env" "memory" (memory 4 16 shared))
    (data $rodata "hello")
    (data $data "\\01\\02")
    (data $tdata "tls!")
    ${active ? '(data (i32.const 64) "x")' : ""}
    (func $init
      block block block
        i32.const ${FLAG} i32.const 0 i32.const 1 i32.atomic.rmw.cmpxchg
        br_table 0 1 2
      end
      i32.const 0x10000 i32.const 0 i32.const 5 memory.init $rodata
      i32.const 0x30008 i32.const 0 i32.const 2 memory.init $data
      ${extra}
      i32.const 0x30010 i32.const 0 i32.const 16 memory.fill
      i32.const ${FLAG} i32.const 2 i32.atomic.store
      i32.const ${FLAG} i32.const -1 memory.atomic.notify drop
      br 1
      end
      i32.const ${FLAG} i32.const 1 i64.const -1 memory.atomic.wait32 drop
      end
      data.drop $rodata data.drop $data)
    (func (export "tls") (param i32) local.get 0 i32.const 0 i32.const 4 memory.init $tdata)
    (start $init))`;
  return new Uint8Array(execFileSync("wasm-tools", ["parse", "-"], { input: wat }));
}

// What the kernel does: anon zero image, file extents at their VA, then the
// start function runs.
function run(bytes, pages, { mapped = true } = {}) {
  const module = new WebAssembly.Module(bytes);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const ram = new Uint8Array(memory.buffer);
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  if (mapped && new TextDecoder().decode(bytes.subarray(15, 28)) === NAME) {
    for (let i = 0; i < header.getUint32(32, true); i++) {
      const [vaddr, offset, size] = [0, 4, 8].map((o) => header.getUint32(36 + 12 * i + o, true));
      ram.set(bytes.subarray(offset, offset + size), vaddr);
    }
  }
  const imports = {};
  for (const { module: m, name, kind } of WebAssembly.Module.imports(module)) {
    imports[m] ??= {};
    imports[m][name] = kind === "memory" ? memory : () => assert.fail(`start called ${name}`);
  }
  new WebAssembly.Instance(module, imports);
  return ram;
}

function check_layout(bytes, extents) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  assert.equal(bytes[8], 0);
  assert.equal(bytes[14], NAME.length);
  const size = (bytes[9] & 127) | ((bytes[10] & 127) << 7) | ((bytes[11] & 127) << 14) | ((bytes[12] & 127) << 21) | (bytes[13] << 28);
  assert.equal(view.getUint32(28, true), 1);
  const count = view.getUint32(32, true);
  assert.ok(count >= 1 && count <= MAX_EXTENTS && 36 + 12 * count <= 256);
  let prev = 0;
  for (const e of extents) {
    for (const v of [e.vaddr, e.offset, e.size]) assert.equal(v % PAGE, 0);
    assert.ok(e.size > 0 && e.vaddr >= prev && e.offset + e.size <= 14 + size);
    prev = e.vaddr + e.size;
  }
}

test("packed image equals what the start function would have written", () => {
  const original = lld_like();
  const { bytes, extents, pages } = pack(original);
  check_layout(bytes, extents);
  assert.deepEqual(
    extents.map((e) => e.vaddr),
    [0x10000, 0x30000],
  );
  assert.deepEqual(run(bytes, pages), run(original, pages));
  // Without the mapping the start function would see flag 0 and copy from
  // now-empty segments: a trap, never silently wrong memory.
  assert.throws(() => run(bytes, pages, { mapped: false }), WebAssembly.RuntimeError);
});

// Everything but the new custom section and the emptied segments must match.
function assert_preserved(original, packed) {
  const body = (bytes) =>
    sections(bytes)
      .filter((s) => s.id !== 11 && s.name !== NAME)
      .map((s) => Buffer.from(bytes.subarray(s.start, s.end)).toString("hex"));
  assert.deepEqual(body(packed), body(original));
}

test("code and untouched segments stay byte-identical", () => {
  const original = lld_like();
  const { bytes } = pack(original);
  assert_preserved(original, bytes);
  assert.match(execFileSync("wasm-tools", ["print", "-"], { input: bytes }).toString(), /\(data \$tdata [^"]*"tls!"\)/);
});

test("transformer accepts the packed module", async () => {
  const { transform_user_module } = await import("../packages/kernel/src/mmu.ts");
  const { bytes } = pack(lld_like());
  assert.ok(WebAssembly.validate(transform_user_module(new Uint8Array(bytes))));
});

test("fails closed on shapes it does not understand", () => {
  assert.throws(() => pack(lld_like({ active: true })), /active data/);
  assert.throws(() => pack(lld_like({ extra: "i32.const 0 i32.const 0 i32.const 5 memory.init $rodata" })), /segment use/);
  assert.throws(() => pack(lld_like({ extra: "nop" })), /unsupported start/);
  assert.throws(() => pack(pack(lld_like()).bytes), /already packed/);
});

for (const path of (process.env.LOWLAND_PACK_SAMPLES ?? "").split(":").filter(Boolean)) {
  test(`real executable ${path}`, async () => {
    const original = new Uint8Array(readFileSync(path));
    const { bytes, extents, pages } = pack(original);
    check_layout(bytes, extents);
    assert.deepEqual(run(bytes, pages), run(original, pages));
    assert_preserved(original, bytes);
    const { transform_user_module } = await import("../packages/kernel/src/mmu.ts");
    assert.ok(WebAssembly.validate(transform_user_module(new Uint8Array(bytes))));
  });
}
