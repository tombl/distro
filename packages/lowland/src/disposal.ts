// SPDX-License-Identifier: MIT

/*
 * Safari before 27.3 and Firefox before 141 have neither symbol. These fall
 * back to the ones that `using` looks for there when esbuild or Babel compiled
 * it. TypeScript's throws instead, so guest/client.ts calls `close()` itself.
 * Once this library requires browsers that have both symbols, delete this file
 * and use the global ones, and `await using` in guest/client.ts.
 */
export const dispose: typeof Symbol.dispose = Symbol.dispose ?? Symbol.for("Symbol.dispose");
export const asyncDispose: typeof Symbol.asyncDispose =
  Symbol.asyncDispose ?? Symbol.for("Symbol.asyncDispose");
