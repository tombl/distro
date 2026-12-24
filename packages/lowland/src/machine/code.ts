// SPDX-License-Identifier: MIT

/*
 * Code a process loads as it runs: shared libraries, and what a JIT emits.
 * The kernel keeps the list, and has each thread of the process link every
 * module into its own instance, at the same table indices (see
 * arch/wasm/kernel/code.c). This half only instantiates: it resolves no
 * names and keeps no policy.
 */

import { outlive_instance } from "./instances.ts";
import type { Instance, UserContext } from "./wasm.ts";

const libraries = new WeakMap<WebAssembly.Module, boolean>();

/** Whether a module follows the tool conventions for dynamic linking. */
export function is_library(module: WebAssembly.Module): boolean {
  let library = libraries.get(module);
  if (library === undefined) {
    library = WebAssembly.Module.customSections(module, "dylink.0").length > 0;
    libraries.set(module, library);
  }
  return library;
}

// The words of struct wasm_code_host in asm/wasm_imports.h.
const HANDLE = 0;
const CACHED = 1;
const IMAGE = 2;
const LINKS = 3;
const NR_IMPORTS = 4;
const NR_SLOTS = 5;
const FIRST_SLOT = 6;
const TABLE_BASE = 7;
const TABLE_SIZE = 8;
const WORDS = 9;

// The values of struct wasm_code_link's from in uapi/asm/code.h.
const VALUE = -1;
const CELL = -2;
const SELF = -3;
const PROCESS = -4;
const ENTRY = -5;

const WASM_CODE_NEED_BYTES = 1;
const ENOEXEC = -8;
const ENOMEM = -12;

const export_names = new WeakMap<WebAssembly.Module, string[]>();

function names_of(module: WebAssembly.Module): string[] {
  let names = export_names.get(module);
  if (!names) {
    names = WebAssembly.Module.exports(module).map(({ name }) => name);
    export_names.set(module, names);
  }
  return names;
}

export class LoadedCode {
  readonly image: WebAssembly.Instance;
  readonly #context: UserContext;
  readonly #kernel: Instance;
  readonly #kernel_memory: WebAssembly.Memory;
  readonly #instances = new Map<number, WebAssembly.Instance>();

  constructor(
    context: UserContext,
    image: WebAssembly.Instance,
    kernel: Instance,
    kernel_memory: WebAssembly.Memory,
  ) {
    this.#context = context;
    this.image = image;
    this.#kernel = kernel;
    this.#kernel_memory = kernel_memory;
  }

  #export(from: number, index: number): WebAssembly.ExportValue {
    const module = from === 0 ? this.#context.module : this.#context.code.get(from);
    const instance = from === 0 ? this.image : this.#instances.get(from);
    const name = module && names_of(module)[index];
    if (!instance || name === undefined) throw new WebAssembly.LinkError("no such export");
    return instance.exports[name]!;
  }

  #process(module: string, name: string, kind: string): WebAssembly.ImportValue {
    if (kind === "memory") return this.#context.memory;
    if (kind === "table" || (kind === "global" && name === "__stack_pointer")) {
      const value = this.image.exports[kind === "table" ? "__indirect_function_table" : name];
      if (value) return value;
    }
    if (module === "linux" && name === "syscall") return this.#kernel.exports.syscall;
    if (module === "linux" && name === "get_thread_area")
      return this.#kernel.exports.get_thread_area;
    throw new WebAssembly.LinkError(`no ${module}.${name} in the process`);
  }

  /** Implements user.code_link: see asm/wasm_imports.h. */
  link(
    address: number,
    bytes: Uint8Array<ArrayBuffer> | null,
    cached: ReadonlyMap<number, WebAssembly.Module>,
    publish: (handle: number, module: WebAssembly.Module, image: number) => void,
  ): number {
    const code = new Uint32Array(this.#kernel_memory.buffer, address, WORDS);
    const handle = code[HANDLE]!;
    let module = this.#context.code.get(handle) ?? cached.get(code[CACHED]!);
    if (!module && !bytes) return WASM_CODE_NEED_BYTES;
    try {
      module ??= new WebAssembly.Module(bytes!);
      const imports = WebAssembly.Module.imports(module);
      const nr_imports = code[NR_IMPORTS]!;
      const nr_slots = code[NR_SLOTS]!;
      if (imports.length !== nr_imports) return ENOEXEC;
      const links = new Int32Array(
        this.#kernel_memory.buffer,
        code[LINKS]!,
        2 * (nr_imports + nr_slots),
      );

      const table = this.image.exports.__indirect_function_table;
      if (!(table instanceof WebAssembly.Table)) return ENOEXEC;
      const end = code[TABLE_BASE]! + code[TABLE_SIZE]!;
      if (table.length < end) table.grow(end - table.length);
      const first_slot = code[FIRST_SLOT]!;
      const fill = (own: WebAssembly.Instance | null) => {
        for (let i = 0; i < nr_slots; i++) {
          const from = links[2 * (nr_imports + i)]!;
          const index = links[2 * (nr_imports + i) + 1]!;
          if ((from === SELF) !== (own !== null)) continue;
          const value = own ? own.exports[names_of(module!)[index]!] : this.#export(from, index);
          table.set(first_slot + i, value);
        }
      };
      fill(null);

      const values: Record<string, Record<string, WebAssembly.ImportValue>> = {};
      for (const [i, { module: space, name, kind }] of imports.entries()) {
        const from = links[2 * i]!;
        const value = links[2 * i + 1]!;
        const names = (values[space] ??= {});
        if (from === VALUE) names[name] = value;
        else if (from === CELL) {
          names[name] = new WebAssembly.Global({ value: "i32", mutable: true }, value);
        } else if (from === PROCESS) names[name] = this.#process(space, name, kind);
        else if (from === ENTRY) names[name] = table.get(value) as WebAssembly.ImportValue;
        else names[name] = this.#export(from, value) as WebAssembly.ImportValue;
      }
      const instance = new WebAssembly.Instance(module, values);
      outlive_instance(instance, this.#context.memory);
      fill(instance);

      this.#instances.set(handle, instance);
      this.#context.code.set(handle, module);
      if (code[IMAGE]) {
        const image = code[IMAGE]!;
        const cache_handle = new Uint32Array(this.#kernel_memory.buffer, image, 1)[0]!;
        // It has no bounds of its own that an exec could use.
        (cached as Map<number, WebAssembly.Module>).set(cache_handle, module);
        publish(cache_handle, module, image);
      }
      return 0;
    } catch (error) {
      if (error instanceof RangeError) return ENOMEM;
      console.warn("lowland: loading code:", error);
      return ENOEXEC;
    }
  }

  /** Implements user.code_unlink. */
  unlink(address: number): void {
    const code = new Uint32Array(this.#kernel_memory.buffer, address, WORDS);
    const handle = code[HANDLE]!;
    if (!this.#instances.delete(handle)) return;
    this.#context.code.delete(handle);
    const table = this.image.exports.__indirect_function_table as WebAssembly.Table;
    const end = Math.min(code[TABLE_BASE]! + code[TABLE_SIZE]!, table.length);
    for (let i = code[TABLE_BASE]!; i < end; i++) table.set(i, null);
  }
}
