// SPDX-License-Identifier: MIT

// Executables no compiler emits, for probing how exec handles them. Each is
// small enough that every length and index is one byte.

import { type Artifact, file } from "../../src/build/index.ts";

const sized = (...bytes: number[]) => [bytes.length, ...bytes];
const text = (value: string) => sized(...new TextEncoder().encode(value));
const section = (id: number, ...items: number[][]) => [id, ...sized(items.length, ...items.flat())];

const I32 = 0x7f;
const signature = (parameters: number, results: number) => [
  0x60,
  ...sized(...Array(parameters).fill(I32)),
  ...sized(...Array(results).fill(I32)),
];
const TO_NOTHING = signature(0, 0);
const COPY_SIGINFO = signature(1, 1);
const SYSCALL = signature(7, 1);

const types = (...items: number[][]) => section(1, ...items);
const imports = (...items: number[][]) => section(2, ...items);
/** A shared memory of at least one page, as every executable imports. */
const memory = (...maximum: number[]) => [...text("env"), ...text("memory"), 2, 3, 1, ...maximum];
const import_function = (name: string, type: number) => [...text("linux"), ...text(name), 0, type];
/** The type of each function defined here. */
const functions = (...type: number[]) => section(3, ...type.map((index) => [index]));
const export_start = (index: number) => section(7, [...text("_start"), 0, index]);
/** Runs a function during instantiation, before `_start`. */
const start = (index: number) => [8, ...sized(index)];
const code = (...bodies: number[][]) =>
  section(10, ...bodies.map((body) => sized(0, ...body, END)));

const END = 0x0b;
const UNREACHABLE = 0x00;
const DROP = 0x1a;
const EQUAL = 0x46;
const AND = 0x71;
const constant = (...leb128: number[]) => [0x41, ...leb128];
const zeros = (count: number) => Array.from({ length: count }, () => constant(0)).flat();
const call = (index: number) => [0x10, index];
const ENOSYS = constant(0x5a); // -38

const executable = (...sections: number[][]): Artifact =>
  file(Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]), { mode: 0o755 });

/** Defines its memory, where an executable must import it. */
export const module_defined_memory = executable(
  types(TO_NOTHING),
  functions(0),
  section(5, [0, 1]),
  export_start(0),
  code([]),
);

/** Compiles, but its data lies past its memory's initial size, so instantiating it fails. */
export const data_past_memory = executable(
  types(TO_NOTHING),
  imports(memory(2)),
  functions(0),
  export_start(0),
  code([]),
  section(11, [0, ...constant(0x80, 0x80, 0x08), END, ...text("past the end")]),
);

/**
 * Its start function runs while the exec that loads it can still fail, so a
 * syscall or siginfo copy from it must fail with ENOSYS rather than act for
 * the old image. `_start` exits with status 5 if both did, and 6 otherwise.
 */
export const start_syscall = executable(
  types(SYSCALL, COPY_SIGINFO, TO_NOTHING),
  imports(memory(2), import_function("syscall", 0), import_function("copy_siginfo", 1)),
  functions(2, 2),
  section(6, [I32, 1, ...constant(0), END]),
  export_start(3),
  start(2),
  code(
    [
      ...[...constant(0xac, 0x01), ...zeros(6), ...call(0), ...ENOSYS, EQUAL], // getpid()
      ...[...constant(0), ...call(1), ...ENOSYS, EQUAL], // over the start of the old image
      ...[AND, 0x04, 0x40, ...constant(1), 0x24, 0, END], // if (both) ok = 1
    ],
    [
      // exit_group(ok ? 5 : 6)
      ...[...constant(0xde, 0x00), ...constant(5), ...constant(6), 0x23, 0, 0x1b],
      ...[...zeros(5), ...call(0), DROP, UNREACHABLE],
    ],
  ),
);

const trap_in_start = (...maximum: number[]) =>
  executable(
    types(COPY_SIGINFO, TO_NOTHING),
    imports(memory(...maximum), import_function("copy_siginfo", 0)),
    functions(1, 1),
    export_start(2),
    start(1),
    code([...constant(0), ...call(0), DROP, UNREACHABLE], [UNREACHABLE]),
  );

/**
 * Its start function copies siginfo, which fails, then traps, so exec fails
 * after the image's memory was allocated.
 */
export const start_trap = trap_in_start(2);

/**
 * The same with the platform's default maximum of 256 MiB, which is also the
 * copy-exec probe's, so that a COPY clone's exec instantiates it in place, past
 * the point of no return, where the trap kills the task.
 */
export const start_trap_large = trap_in_start(0x80, 0x20);
