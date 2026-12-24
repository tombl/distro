// SPDX-License-Identifier: MIT

/*
 * The page's half of the exec cache: the compiled user images of one boot,
 * by the handles the kernel gives them. The kernel owns everything else,
 * which images to keep, for how long, and which exec compiles one (see
 * arch/wasm/kernel/exec_cache.c). The page holds the Modules because only it
 * outlives every worker.
 */

import { assert } from "../internal/assert.ts";

/** The words of struct wasm_exec_image in asm/wasm_imports.h. */
export const EXEC_IMAGE_HANDLE = 0;
export const EXEC_IMAGE_IRQ = 1;
export const EXEC_IMAGE_MINIMUM_PAGES = 2;
export const EXEC_IMAGE_MAXIMUM_PAGES = 3;
/** Set to 1 by the page once it holds the image, before it raises the irq. */
export const EXEC_IMAGE_PUBLISHED = 4;
export const EXEC_IMAGE_WORDS = 5;

/** Bounds of a machine's exec cache. */
export interface ExecCacheOptions {
  /** Most images kept. Default 64. */
  maxEntries?: number;
  /**
   * Most bytes of executables kept, counted by their file sizes. Default
   * 256 MiB. The memory an engine holds for a compiled image is more than
   * the file: its bytes plus the machine code, which an engine may compile
   * again in a faster tier as the program runs, so the total can come to
   * several times this bound.
   */
  maxBytes?: number;
  /**
   * How long an image stays unused before the cache drops it. Default 5
   * minutes. `Infinity` turns the timeout off, leaving images until eviction
   * or reboot.
   */
  idleTimeoutMs?: number;
}

/** The kernel command line arguments that set a cache's bounds. */
export function exec_cache_args(options: ExecCacheOptions | false | undefined): string[] {
  if (options === false) return ["wasm_exec_cache.max_entries=0"];
  const { maxEntries, maxBytes, idleTimeoutMs } = options ?? {};
  const args = [];
  if (maxEntries !== undefined) {
    assert(
      Number.isInteger(maxEntries) && maxEntries >= 0 && maxEntries < 2 ** 32,
      "execCache.maxEntries must be a non-negative integer",
    );
    args.push(`wasm_exec_cache.max_entries=${maxEntries}`);
  }
  if (maxBytes !== undefined) {
    assert(maxBytes >= 0, "execCache.maxBytes must not be negative");
    // The kernel counts bytes in a 32-bit word.
    args.push(`wasm_exec_cache.max_bytes=${Math.min(Math.floor(maxBytes), 2 ** 32 - 1)}`);
  }
  if (idleTimeoutMs !== undefined) {
    assert(idleTimeoutMs > 0, "execCache.idleTimeoutMs must be positive");
    // 0 is no timeout to the kernel, as is anything past a 32-bit count of ms.
    const ms = idleTimeoutMs >= 2 ** 32 ? 0 : Math.max(1, Math.round(idleTimeoutMs));
    args.push(`wasm_exec_cache.idle_ms=${ms}`);
  }
  return args;
}

/** Smaller programs compile in less time than it takes to notice. */
const COMPILED_MIN_BYTES = 1 << 20;
/** What one machine's exec cache keeps by default. */
const COMPILED_MAX_BYTES = 256 << 20;

/**
 * Keeps the large programs that machines compile, so that later machines in
 * this process start them compiled. V8 gives equal modules one copy of their
 * code for as long as any of them is alive, and compares all their bytes
 * first, so nothing here can be out of date: a program that changed is another
 * module. Holding a Module is all it takes. No one ever asks for it back.
 */
export class CompiledPrograms {
  // By size, a cheap way to tell a program compiled again from a new one.
  // Two programs of one size only cost each other this.
  readonly #modules = new Map<number, WebAssembly.Module>();
  #bytes = 0;

  /** How many programs it keeps. */
  get size(): number {
    return this.#modules.size;
  }

  add(module: WebAssembly.Module, bytes: number): void {
    if (bytes < COMPILED_MIN_BYTES) return;
    if (this.#modules.delete(bytes)) this.#bytes -= bytes;
    this.#modules.set(bytes, module);
    this.#bytes += bytes;
    // The least recently compiled go first, but never the one just added.
    for (const oldest of this.#modules.keys()) {
      if (this.#bytes <= COMPILED_MAX_BYTES || oldest === bytes) break;
      this.#modules.delete(oldest);
      this.#bytes -= oldest;
    }
  }
}

/** The Modules of one boot's exec cache. */
export class ExecModules {
  readonly #modules = new Map<number, WebAssembly.Module>();
  readonly #compiled?: CompiledPrograms;

  constructor(compiled?: CompiledPrograms) {
    this.#compiled = compiled;
  }

  get size(): number {
    return this.#modules.size;
  }

  /** Stores the image compile_end() published under handle. */
  put(handle: number, module: WebAssembly.Module, bytes: number): void {
    assert(!this.#modules.has(handle), `exec cache handle ${handle} reused`);
    this.#modules.set(handle, module);
    this.#compiled?.add(module, bytes);
  }

  /** The image for an exec successor of a cache hit, which the kernel holds. */
  take(handle: number): WebAssembly.Module {
    const module = this.#modules.get(handle);
    assert(module, `exec cache handle ${handle} missing`);
    return module;
  }

  /** Every image, by handle, but those in `except`. */
  entries(except?: ReadonlySet<number>): [number, WebAssembly.Module][] {
    const entries: [number, WebAssembly.Module][] = [];
    for (const entry of this.#modules) if (!except?.has(entry[0])) entries.push(entry);
    return entries;
  }

  handles(): number[] {
    return [...this.#modules.keys()];
  }

  /** Drops an image that no exec will ask for again. */
  drop(handle: number): void {
    this.#modules.delete(handle);
  }

  /** Drops every Module: the boot is over. */
  clear(): void {
    this.#modules.clear();
  }
}

const modules_of = new WeakMap<object, () => number>();

/** Registers how many Modules a machine's page holds, for tests. */
export function register_exec_modules(machine: object, count: () => number): void {
  modules_of.set(machine, count);
}

/** How many Modules the machine's current boot holds. Not public API. */
export function exec_modules(machine: object): number | undefined {
  return modules_of.get(machine)?.();
}
