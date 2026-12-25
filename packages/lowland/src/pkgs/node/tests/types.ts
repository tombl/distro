// SPDX-License-Identifier: MIT
// Node removes the types with SWC, which is a WebAssembly module.

interface Named {
  name: string;
}
const greet = <T extends Named>({ name }: T, times?: number): string =>
  `hello ${name}`.repeat(times ?? 1);
console.log(greet({ name: "types" } satisfies Named));
