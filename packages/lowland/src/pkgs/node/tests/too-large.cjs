// SPDX-License-Identifier: MIT

// Calls a function that is too large to be compiled, and has V8 try to several
// times. The objects have four shapes, so that each access is code for four.
const lines = Array.from(
  { length: 900 },
  (_, i) => `sum = (sum + object.a * ${i} + object.b[sum & 7]) | 0; object.a = sum ^ ${i};`,
);
const large = new Function(
  `return function large(object) { let sum = 0; ${lines.join("\n")} return sum; }`,
)();
const prepare = new Function("f", "%PrepareFunctionForOptimization(f)");
const optimize = new Function("f", "%OptimizeFunctionOnNextCall(f)");

const b = [1, 2, 3, 4, 5, 6, 7, 8];
const run = () =>
  [
    { a: 1, b },
    { b, a: 1 },
    { c: 0, a: 1, b },
    { d: 0, b, a: 1 },
  ]
    .map(large)
    .join();

prepare(large);
const interpreted = run();
for (let i = 0; i < 3; i++) {
  optimize(large);
  if (run() !== interpreted) throw new Error("another result");
}
