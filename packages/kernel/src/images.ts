// SPDX-License-Identifier: MIT

import { transform_user_module } from "./mmu.ts";
import { user_module_imports_supported_bytes, type UserContext } from "./wasm.ts";
import { read_header, read_wasm_memories } from "./wasm_binary.ts";

export interface Image {
  module: WebAssembly.Module;
  pages: number;
  source?: Uint8Array<SharedArrayBuffer>;
}

// The fork/exec path stays synchronous in all three engines. A child receives
// its parent's recent modules by structured clone, with no instance state.
// Limit how much source a process lineage can keep alive and compare exact
// bytes: neither inode reuse nor an in-place rewrite can revive stale code.
const maxEntries = 4;
const maxBytes = 8 * 1024 * 1024;

function same_bytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  const n = a.length >>> 2;
  const x = new Uint32Array(a.buffer, a.byteOffset, n);
  const y = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
  for (let i = n * 4; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function prepare_image(
  bytes: Uint8Array<ArrayBuffer>,
  parent: UserContext | null,
): UserContext {
  const recent = parent?.recent ?? [];
  let image = recent.find((entry) => entry.source && same_bytes(entry.source, bytes));
  if (!image) {
    const memories = read_wasm_memories(bytes);
    const memory = memories.imports[0];
    if (
      memories.definitions.length !== 0 ||
      memories.imports.length !== 1 ||
      memory?.module !== "env" ||
      memory.name !== "memory" ||
      memory.type.address !== "i32" ||
      !memory.type.shared ||
      memory.type.maximum === undefined ||
      !user_module_imports_supported_bytes(bytes)
    )
      throw new TypeError("unsupported Lowland executable");

    image = {
      module: new WebAssembly.Module(transform_user_module(bytes, { inline: true, tlb: true })),
      pages: Number(memory.type.minimum),
    };
    if (bytes.length <= maxBytes) {
      image.source = new Uint8Array(new SharedArrayBuffer(bytes.length));
      image.source.set(bytes);
    }
  }
  const keep: Image[] = [];
  let left = maxBytes;
  for (const entry of [image, ...recent]) {
    if (entry.source && !keep.includes(entry) && entry.source.length <= left) {
      keep.push(entry);
      left -= entry.source.length;
      if (keep.length === maxEntries) break;
    }
  }
  return { image, recent: keep, bindings: [] };
}

// The caller maps data itself and passes virtual pointers. Start functions
// must never run inside a syscall and per-instance state cannot be replayed
// in the Worker created by clone.
export function prepare_code(bytes: Uint8Array<ArrayBuffer>, parent: UserContext) {
  const input = read_header(bytes);
  while (!input.done) {
    const id = input.byte();
    input.span();
    if (id === 4 || id === 6 || id === 8 || id === 9 || id === 11) {
      throw new TypeError("only stateless code modules can be published");
    }
  }
  return prepare_image(bytes, parent);
}
