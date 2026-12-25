// SPDX-License-Identifier: MIT

/**
 * Builds software from descriptions of it, and keeps what each step made.
 *
 * @example Compile a program
 * ```ts
 * const source = tree({ "/hello.c": file(new URL("./hello.c", import.meta.url)) });
 * const hello = exec({
 *   root: union(compiler, source),
 *   argv: ["cc", "hello.c", "-o", "/out"],
 *   env: { PATH: "/usr/bin" },
 * });
 * const program = await build(hello, {
 *   store: diskStore("cache"),
 *   executor: machineExecutor(),
 * });
 * ```
 */

export {
  type Artifact,
  download,
  exec,
  type ExecOptions,
  file,
  image,
  merge,
  select,
  symlink,
  tree,
  union,
} from "./artifact.ts";
export { build, type BuildEvent, type BuildOptions, type Executor, type Step } from "./build.ts";
export { machineExecutor } from "./machine.ts";
export { type Hash, memoryStore, type Store } from "./store.ts";
