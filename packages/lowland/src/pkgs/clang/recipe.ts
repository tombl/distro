// SPDX-License-Identifier: MIT

import { select, tree } from "../../build/value.ts";
import { pkg } from "../lib/pkg.ts";
import { seed } from "../lib/seed.ts";

const PROGRAMS = [
  ...["clang", "clang++", "cc", "c++", "lld", "wasm-ld"],
  ...["llvm-ar", "llvm-ranlib", "ar", "ranlib"],
  // Clang reads its default options from beside itself.
  "wasm32-unknown-linux-musl.cfg",
];

/** The compiler every recipe builds with, taken from the seed. */
export default /* @__PURE__ */ pkg(() => ({
  name: "clang",
  version: "22.1.8",
  description: "Compile C and C++ programs, with musl and libc++",
  license: "Apache-2.0 WITH LLVM-exception AND MIT",
  output: tree(
    Object.fromEntries(
      [...PROGRAMS.map((name) => `/usr/bin/${name}`), "/usr/include", "/usr/lib"].map((path) => [
        path,
        select(seed, path),
      ]),
    ),
  ),
}));
