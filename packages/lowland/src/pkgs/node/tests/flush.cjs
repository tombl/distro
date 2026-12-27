// SPDX-License-Identifier: MIT
// Calls functions that V8 has dropped the bytecode of, each with a new context,
// which a garbage collection moves if it happens while V8 compiles the function.
// Needs --stress-flush-code, --no-incremental-marking and a small heap. Then the
// functions don't fit in it together. A collection drops them all, and compiling
// them again fills the heap until the next one.

const statements = Array.from(
  { length: 150 },
  (_, i) => `list.push({ a${i}: x + ${i}, b: "s${i}", f: () => x + ${i} });`,
).join("\n");
const calls = Array.from(
  { length: 120 },
  (_, i) => `{
    const context = { round };
    const f = (x) => {
      const list = [];
      ${statements}
      // Uses the memory that the context may have been moved from.
      for (let n = 0; n < 80; n++) new Array(8000);
      return context.round + x + ${i};
    };
    const result = f(1);
    if (result !== round + 1 + ${i}) throw new Error(\`\${result} in round \${round}\`);
  }`,
).join("\n");
const run = new Function(`for (let round = 0; round < 10; round++) { ${calls} }`);
run();
console.log("done");
