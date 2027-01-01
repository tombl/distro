// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { compile_wat } from "../../test/helpers.ts";
import { bootMachine } from "./index.ts";
import { check_kernel } from "./kernel_interface.ts";

const SMALL_KERNEL = `(module
  (import "env" "memory" (memory 1 1 shared))
  (import "boot" "get_initrd" (func (param i32 i32) (result i32)))
  (table (export "__indirect_function_table") 1 funcref)
  (func (export "boot"))
  (func (export "trigger_irq") (param i32))
  (func (export "syscall") (param i32 i32 i32 i32 i32 i32 i32) (result i32) unreachable)
  (func (export "get_thread_area") (result i32) unreachable)
  (func (export "copy_siginfo") (param i32) (result i32) unreachable)
  (func (export "clear_siginfo")))`;

test("the packaged kernel matches the library", async () => {
  check_kernel(await readFile(new URL("../../vmlinux.wasm", import.meta.url)));
});

test("a kernel may import less than the library provides", () => {
  check_kernel(compile_wat(SMALL_KERNEL));
});

test("a kernel that doesn't match fails to boot, with every difference in the error", async (t) => {
  const other = SMALL_KERNEL.replace('"get_initrd"', '"get_ramdisk"')
    .replace('(export "clear_siginfo")', "")
    .replace('"trigger_irq") (param i32)', '"trigger_irq") (param i32 i64)')
    .replace("(table", '(import "kernel" "get_now_nsec" (func (result i32)))\n(table');
  const directory = await mkdtemp(path.join(tmpdir(), "lowland-kernel-"));
  t.after(() => rm(directory, { recursive: true }));
  const file = path.join(directory, "vmlinux.wasm");
  await writeFile(file, compile_wat(other));
  await assert.rejects(bootMachine({ cpus: 1, kernel: pathToFileURL(file) }), {
    message: `this kernel does not fit this version of lowland. Build it from the exact commit of tombl/linux that this version uses:
- it imports boot.get_ramdisk, which the library does not provide
- it imports kernel.get_now_nsec as ->i32, not () -> i64
- it exports trigger_irq as i32,i64->, not (irq: i32) -> void
- it does not export clear_siginfo`,
  });
});
