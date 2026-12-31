// SPDX-License-Identifier: MIT

import { select, tree } from "../../build/value.ts";
import { pkg } from "../lib/pkg.ts";
import { seeds } from "../lib/seed.ts";

const PROGRAMS = [
  "clang",
  "clang++",
  "cc",
  "c++",
  "lld",
  "wasm-ld",
  "llvm-ar",
  "llvm-ranlib",
  "ar",
  "ranlib",
];

/** The compiler every recipe builds with, taken from the seed. */
export default /* @__PURE__ */ pkg(() => ({
  name: "clang",
  version: "23.1.8",
  description: "Compile C and C++ programs, with musl and libc++",
  license: "Apache-2.0 WITH LLVM-exception AND MIT",
  output: tree(
    Object.fromEntries(
      [...PROGRAMS.map((name) => `/usr/bin/${name}`), "/usr/include", "/usr/lib"].map((path) => [
        path,
        select(seeds.clang, path),
      ]),
    ),
  ),
}));
