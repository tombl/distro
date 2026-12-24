// SPDX-License-Identifier: MIT

/*
 * What a worker runs user code with: a memory, which its process shares, and a
 * function table of its own. The kernel fills the table: it names a module by
 * the handle it compiled it under, and passes a list of everything a module may
 * import. The host passes that on without a look at the names, or at what the
 * module is.
 */

import { outlive_instance } from "./instances.ts";

/** Kernel error codes for what an engine throws. */
export const ENOEXEC = -8;
export const ENOMEM = -12;

/** ENOEXEC for what is wrong with a module, and ENOMEM for all else. */
export function module_errno(error: unknown): number {
  return error instanceof WebAssembly.CompileError ||
    error instanceof WebAssembly.LinkError ||
    error instanceof WebAssembly.RuntimeError
    ? ENOEXEC
    : ENOMEM;
}

/** A module, by the kernel's name for it. */
export interface UserModule {
  handle: number;
  module: WebAssembly.Module;
}

/** Values of enum wasm_offer_kind in asm/wasm_imports.h. */
const OFFER_FUNCTION = 0;
const OFFER_MEMORY = 1;
const OFFER_TABLE = 2;
/** The size of struct wasm_offer. */
const OFFER_BYTES = 16;

function read_name(kernel: DataView, address: number): string {
  let name = "";
  for (let i = address, byte; (byte = kernel.getUint8(i)) !== 0; i++) {
    name += String.fromCharCode(byte);
  }
  return name;
}

/** What {@link Space} has when a message carries it: tables cannot be sent. */
export interface SpaceParts {
  readonly memory: WebAssembly.Memory;
  /** The JS API cannot recover a memory's maximum after construction. */
  readonly maximum_pages: number;
  /** What the kernel fills the table with. */
  readonly module: UserModule;
}

export class Space implements SpaceParts {
  readonly memory: WebAssembly.Memory;
  readonly maximum_pages: number;
  readonly module: UserModule;
  readonly table = new WebAssembly.Table({ initial: 0, element: "anyfunc" });

  constructor({ memory, maximum_pages, module }: SpaceParts) {
    this.memory = memory;
    this.maximum_pages = maximum_pages;
    this.module = module;
  }

  /** Makes an instance of the module, which fills slots of the table. */
  instantiate(
    table_size: number,
    kernel: { memory: WebAssembly.Memory; functions: WebAssembly.Table },
    offers: number,
    count: number,
  ): void {
    if (this.table.length < table_size) this.table.grow(table_size - this.table.length);
    const view = new DataView(kernel.memory.buffer);
    const offered = (kind: number, value: number): WebAssembly.ImportValue => {
      switch (kind) {
        case OFFER_FUNCTION:
          // A direct wasm-to-wasm link: calls into the kernel never pass
          // through JS.
          return kernel.functions.get(value);
        case OFFER_MEMORY:
          return this.memory;
        case OFFER_TABLE:
          return this.table;
        default:
          throw new Error(`unknown offer kind ${kind}`);
      }
    };
    const imports: WebAssembly.Imports = {};
    for (let i = 0, at = offers; i < count; i++, at += OFFER_BYTES) {
      const [module, name] = [0, 4].map((field) =>
        read_name(view, view.getUint32(at + field, true)),
      );
      (imports[module!] ??= {})[name!] = offered(
        view.getUint32(at + 8, true),
        view.getUint32(at + 12, true),
      );
    }
    outlive_instance(new WebAssembly.Instance(this.module.module, imports), this.memory);
  }
}
