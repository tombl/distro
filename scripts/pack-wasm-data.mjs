#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Store a linked Lowland executable's initial data as page-aligned file
// extents that Linux maps private (copy-on-write) at exec, instead of the
// module copying it in with memory.init on every exec. The packer interprets LLD's
// shared-memory init-once start function (__wasm_init_memory) ahead of time,
// marks it done in the stored image, and empties the segments it would have
// copied. Code and every other section stay byte-identical, so the result is
// still a normal Wasm module and the unchanged start function only drops the
// (now empty) segments. The file layout is mirrored by
// linux arch/wasm/kernel/binfmt_wasm.c. Anything unexpected throws.

import { readFileSync, writeFileSync } from "node:fs";

export const PAGE = 0x10000;
export const NAME = "lowland.image";
export const VERSION = 1;
export const MAX_EXTENTS = 8;
const HEADER = 36; // Fixed offsets up to the extent table

class Cursor {
  constructor(bytes, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.offset = start;
    this.end = end;
  }
  get done() {
    return this.offset >= this.end;
  }
  byte() {
    if (this.offset >= this.end) throw new Error("truncated wasm");
    return this.bytes[this.offset++];
  }
  u32() {
    let v = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.byte();
      v += (b & 127) * 2 ** shift;
      if (!(b & 128)) return v;
    }
    throw new Error("bad leb");
  }
  i32() {
    let v = 0n,
      shift = 0n,
      b;
    do {
      b = this.byte();
      v |= BigInt(b & 127) << shift;
      shift += 7n;
    } while (b & 128);
    if (b & 64) v -= 1n << shift;
    return Number(BigInt.asUintN(32, v));
  }
  skip(n) {
    if (this.offset + n > this.end) throw new Error("truncated wasm");
    this.offset += n;
  }
  expect(...values) {
    for (const v of values) if (this.byte() !== v) throw new Error(`unsupported start function at ${this.offset - 1}`);
  }
}

export function sections(bytes) {
  const header = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  if (bytes.length < 8 || header.some((b, i) => bytes[i] !== b)) throw new Error("not a wasm module");
  const input = new Cursor(bytes, 8);
  const out = [];
  while (!input.done) {
    const start = input.offset;
    const id = input.byte();
    const size = input.u32();
    const body = input.offset;
    input.skip(size);
    let name;
    if (id === 0) {
      const c = new Cursor(bytes, body, input.offset);
      const len = c.u32();
      c.skip(len);
      name = new TextDecoder().decode(bytes.subarray(c.offset - len, c.offset));
    }
    out.push({ id, start, body, end: input.offset, name });
  }
  return out;
}

// Decode LLD's __wasm_init_memory for a shared, imported memory and return
// the init flag address and the writes the init branch performs.
function init_memory(code) {
  const c = code;
  if (c.u32() !== 0) throw new Error("unsupported start function locals");
  c.expect(0x02, 0x40, 0x02, 0x40, 0x02, 0x40, 0x41);
  const flag = c.i32();
  c.expect(0x41, 0x00, 0x41, 0x01, 0xfe, 0x48, 0x02, 0x00, 0x0e, 0x02, 0x00, 0x01, 0x02, 0x0b);
  const writes = [];
  for (;;) {
    c.expect(0x41);
    const dst = c.i32();
    if (c.bytes[c.offset] === 0x41 && c.bytes[c.offset + 1] === 0x02) {
      if (dst !== flag) throw new Error("unsupported start function flag store");
      break;
    }
    c.expect(0x41, 0x00, 0x41);
    const len = c.i32();
    c.expect(0xfc);
    const op = c.u32();
    if (op === 8) {
      const segment = c.u32();
      c.expect(0x00);
      writes.push({ dst, len, segment });
    } else if (op === 11) {
      c.expect(0x00);
      writes.push({ dst, len });
    } else throw new Error("unsupported start function bulk op");
  }
  c.expect(0x41, 0x02, 0xfe, 0x17, 0x02, 0x00, 0x41);
  if (c.i32() !== flag) throw new Error("unsupported start function notify");
  c.expect(0x41, 0x7f, 0xfe, 0x00, 0x02, 0x00, 0x1a, 0x0c, 0x01, 0x0b, 0x41);
  if (c.i32() !== flag) throw new Error("unsupported start function wait");
  c.expect(0x41, 0x01, 0x42, 0x7f, 0xfe, 0x01, 0x02, 0x00, 0x1a, 0x0b);
  while (c.bytes[c.offset] === 0xfc) {
    c.expect(0xfc, 0x09);
    c.u32();
  }
  c.expect(0x0b);
  if (!c.done) throw new Error("unsupported start function tail");
  return { flag, writes };
}

/** Pack a linked module. Returns the new module bytes and its extents. */
export function pack(bytes) {
  const list = sections(bytes);
  const get = (id) => list.find((s) => s.id === id);
  if (list.some((s) => s.id === 0 && s.name === NAME)) throw new Error("already packed");

  // Imports: initial page count of the shared env.memory, imported functions.
  const imports = get(2);
  if (!imports) throw new Error("missing imports");
  let c = new Cursor(bytes, imports.body, imports.end);
  let funcs = 0,
    pages;
  for (let n = c.u32(); n > 0; n--) {
    for (let i = 0; i < 2; i++) c.skip(c.u32());
    const kind = c.byte();
    if (kind === 0) {
      c.u32();
      funcs++;
    } else if (kind === 1) {
      c.byte();
      const flags = c.u32();
      c.u32();
      if (flags & 1) c.u32();
    } else if (kind === 2) {
      const flags = c.u32();
      if (pages !== undefined || flags !== 3) throw new Error("need one shared 32-bit memory with a maximum");
      pages = c.u32();
      c.u32();
    } else if (kind === 3) {
      c.byte();
      c.byte();
      c.u32();
    } else if (kind === 4) {
      c.byte();
      c.u32();
    } else throw new Error("unsupported import");
  }
  if (pages === undefined) throw new Error("missing memory import");
  if (get(5)) throw new Error("module defines its own memory");

  const start = get(8);
  if (!start) throw new Error("no start function");
  const index = new Cursor(bytes, start.body, start.end).u32() - funcs;
  const codes = get(10);
  if (!codes || index < 0) throw new Error("unsupported start function");
  c = new Cursor(bytes, codes.body, codes.end);
  if (index >= c.u32()) throw new Error("bad start function");
  for (let i = 0; i < index; i++) c.skip(c.u32());
  const size = c.u32();
  const { flag, writes } = init_memory(new Cursor(bytes, c.offset, c.offset + size));

  // Data: every segment passive; record the ones the init branch consumes.
  const data = get(11);
  const segments = [];
  if (data) {
    c = new Cursor(bytes, data.body, data.end);
    for (let n = c.u32(); n > 0; n--) {
      if (c.u32() !== 1) throw new Error("active data segment");
      const len = c.u32();
      segments.push({ start: c.offset, len });
      c.skip(len);
    }
    if (!c.done) throw new Error("bad data section");
  }

  // Run the init branch into a sparse page image.
  const limit = pages * PAGE;
  const image = new Map();
  const page = (n) => image.get(n) ?? image.set(n, new Uint8Array(PAGE)).get(n);
  const write = (va, src) => {
    for (let at = 0; at < src.length; ) {
      const off = (va + at) % PAGE;
      const n = Math.min(PAGE - off, src.length - at);
      const chunk = src.subarray(at, at + n);
      if (chunk.some((b) => b) || image.has(Math.floor((va + at) / PAGE))) page(Math.floor((va + at) / PAGE)).set(chunk, off);
      at += n;
    }
  };
  const used = new Set();
  for (const w of writes) {
    if (w.dst + w.len > limit) throw new Error("initial data outside initial memory");
    if (w.segment === undefined) {
      write(w.dst, new Uint8Array(w.len));
      continue;
    }
    const s = segments[w.segment];
    if (!s || used.has(w.segment) || s.len !== w.len) throw new Error("unsupported segment use in start function");
    used.add(w.segment);
    write(w.dst, bytes.subarray(s.start, s.start + s.len));
  }
  if (flag % 4 || flag + 4 > limit) throw new Error("bad init flag address");
  write(flag, new Uint8Array([2, 0, 0, 0]));

  // Coalesce nonzero pages into extents; merge the smallest gaps if needed.
  let extents = [];
  for (const n of [...image.keys()].sort((a, b) => a - b)) {
    const last = extents.at(-1);
    if (last && last.end === n) last.end++;
    else extents.push({ first: n, end: n + 1 });
  }
  while (extents.length > MAX_EXTENTS) {
    let best = 0;
    for (let i = 1; i < extents.length - 1; i++)
      if (extents[i + 1].first - extents[i].end < extents[best + 1].first - extents[best].end) best = i;
    extents[best].end = extents[best + 1].end;
    extents.splice(best + 1, 1);
  }

  // Emit: header + custom section + payload, then the original sections with
  // consumed segments emptied.
  const payload_pages = extents.reduce((sum, e) => sum + e.end - e.first, 0);
  const total = PAGE + payload_pages * PAGE;
  const head = new Uint8Array(total);
  const view = new DataView(head.buffer);
  head.set(bytes.subarray(0, 8));
  const body = total - 14;
  head.set([0, (body & 127) | 128, ((body >>> 7) & 127) | 128, ((body >>> 14) & 127) | 128, ((body >>> 21) & 127) | 128, body >>> 28, NAME.length], 8);
  head.set(new TextEncoder().encode(NAME), 15);
  view.setUint32(28, VERSION, true);
  view.setUint32(32, extents.length, true);
  let offset = PAGE;
  const table = extents.map((e, i) => {
    const entry = { vaddr: e.first * PAGE, offset, size: (e.end - e.first) * PAGE };
    view.setUint32(HEADER + 12 * i, entry.vaddr, true);
    view.setUint32(HEADER + 12 * i + 4, entry.offset, true);
    view.setUint32(HEADER + 12 * i + 8, entry.size, true);
    for (let n = e.first; n < e.end; n++, offset += PAGE) if (image.has(n)) head.set(image.get(n), offset);
    return entry;
  });

  const parts = [head];
  for (const s of list) {
    if (s.id !== 11) {
      parts.push(bytes.subarray(s.start, s.end));
      continue;
    }
    const leb = (v, to) => {
      do {
        to.push((v & 127) | (v > 127 ? 128 : 0));
        v >>>= 7;
      } while (v);
    };
    const section = [];
    leb(segments.length, section);
    const chunks = [];
    for (const [i, seg] of segments.entries()) {
      const keep = !used.has(i);
      const prefix = [1];
      leb(keep ? seg.len : 0, prefix);
      chunks.push(Uint8Array.from(prefix));
      if (keep) chunks.push(bytes.subarray(seg.start, seg.start + seg.len));
    }
    const length = section.length + chunks.reduce((sum, ch) => sum + ch.length, 0);
    const header = [11];
    leb(length, header);
    parts.push(Uint8Array.from([...header, ...section]), ...chunks);
  }
  const result = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    result.set(p, at);
    at += p.length;
  }
  return { bytes: result, extents: table, pages };
}

if (import.meta.main) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("usage: pack-wasm-data.mjs <in.wasm> <out.wasm>");
    process.exit(2);
  }
  const { bytes, extents } = pack(new Uint8Array(readFileSync(input)));
  writeFileSync(output, bytes, { mode: 0o755 });
  for (const e of extents) console.log(`va 0x${e.vaddr.toString(16)} size 0x${e.size.toString(16)} file 0x${e.offset.toString(16)}`);
}
