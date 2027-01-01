// SPDX-License-Identifier: MIT

import { type PackDirectory, type PackNode, packTree, type TreeSymlink } from "../erofs/index.ts";
import type { FileSystem, Guest } from "../guest/index.ts";
import type { Built, Executor, Step, StepContext } from "./build.ts";
import { BUILD_CPUS } from "./config.ts";
import { disk } from "./materialize.ts";

const MAX_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 100_000;

// One for each guest CPU. The guest connection keeps up to eight lanes.
const CAPTURE_JOBS = BUILD_CPUS;

type CapturedDirectory = PackDirectory & { entries: Map<string, PackNode> };
type Captured = CapturedDirectory | TreeSymlink | { type: "file"; mode: number; data: Blob };

interface Budget {
  bytes: number;
  entries: number;
}

function take_entry(budget: Budget, path: string) {
  if (--budget.entries < 0) throw new Error(`too many entries at ${path}`);
}

async function capture_file(fs: FileSystem, path: string, signal: AbortSignal, budget: Budget) {
  const file = await fs.open(path);
  try {
    const parts: Blob[] = [];
    for await (const chunk of file.readable) {
      signal.throwIfAborted();
      budget.bytes -= chunk.byteLength;
      if (budget.bytes < 0) throw new Error(`output size limit exceeded at ${path}`);
      parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
    }
    return new Blob(parts);
  } finally {
    await file.close();
  }
}

/** Captures one path. A directory comes back empty, with its entries' names. */
async function capture_entry(
  fs: FileSystem,
  path: string,
  signal: AbortSignal,
  budget: Budget,
): Promise<{ node: Captured; names?: string[] }> {
  signal.throwIfAborted();
  const stat = await fs.lstat(path).catch((cause) => {
    throw new Error(`cannot capture ${path}: ${cause}`, { cause });
  });
  const mode = stat.mode & 0o7777;
  if (stat.isSymlink) return { node: { type: "symlink", target: await fs.readLink(path) } };
  if (stat.isDirectory) {
    const names: string[] = [];
    for await (const { name } of fs.readDir(path)) {
      signal.throwIfAborted();
      take_entry(budget, `${path}/${name}`);
      names.push(name);
    }
    return { node: { type: "directory", entries: new Map(), mode }, names };
  }
  if (!stat.isFile) throw new Error(`${path} is not a file, directory or symlink`);
  if (stat.size > budget.bytes) throw new Error(`output size limit exceeded at ${path}`);
  return { node: { type: "file", mode, data: await capture_file(fs, path, signal, budget) } };
}

/** Stop scheduling on failure, settle active reads and report the first error in input order. */
async function visit_all<T, R>(items: readonly T[], visit: (item: T) => Promise<R>) {
  const results: R[] = [];
  let next = 0;
  let failed = Infinity;
  let failure: unknown;
  const worker = async () => {
    while (failed === Infinity && next < items.length) {
      const index = next++;
      try {
        results[index] = await visit(items[index]!);
      } catch (error) {
        if (index < failed) [failed, failure] = [index, error];
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CAPTURE_JOBS, items.length) }, worker));
  if (failed !== Infinity) throw failure;
  return results;
}

/**
 * Reads the tree at `root` out of the guest, a level at a time.
 * Every file takes several round trips, so entries of a level overlap.
 */
export async function capture(
  fs: FileSystem,
  root: string,
  signal: AbortSignal,
  budget: Budget,
): Promise<Captured> {
  take_entry(budget, root);
  const top = await capture_entry(fs, root, signal, budget);
  let level = [{ path: root, ...top }];
  while (level.length) {
    const children = level.flatMap(({ path, node, names = [] }) =>
      node.type === "directory"
        ? names.map((name) => ({ path: `${path}/${name}`, name, siblings: node.entries }))
        : [],
    );
    const captured = await visit_all(children, ({ path }) =>
      capture_entry(fs, path, signal, budget),
    );
    level = captured.map((entry, index) => {
      const { path, name, siblings } = children[index]!;
      siblings.set(name, entry.node);
      return { path, ...entry };
    });
  }
  return top.node;
}

// The build controls paths inside its own root. Keep the overlay's backing
// directories in the initramfs, out of reach after enterRoot().
async function mount_root(guest: Guest, caches: readonly { path: string; tag?: string }[]) {
  const { MountFlags } = await import("../guest/index.ts");
  const { mount_overlay } = await import("../internal/overlay.ts");
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await mount_overlay(guest, "/system", ["/lower"], "/rw");

  // Resolve each mount point without following links out of the future root.
  async function directory(path: string) {
    let target = "/system";
    for (const part of path.slice(1).split("/")) {
      target += `/${part}`;
      await guest.fs.mkdir(target, { recursive: true, mode: 0o755 });
      if (!(await guest.fs.lstat(target)).isDirectory)
        throw new Error(`invalid mount point: ${path}`);
    }
    return target;
  }
  // These share the overlay's tmpfs, so that together they stay in its limit.
  async function scratch(path: string, mode: number) {
    const source = `/rw/scratch${path}`;
    await guest.fs.mkdir(source, { recursive: true });
    await guest.fs.chmod(source, mode);
    await guest.mount(source, await directory(path), { flags: MountFlags.BIND });
  }
  for (const path of ["/dev", "/sys", "/proc"]) await directory(path);
  for (const [path, mode] of [
    ["/run", 0o755],
    ["/tmp", 0o1777],
  ] as const) {
    if (!caches.some((cache) => cache.path === path)) await scratch(path, mode);
  }
  for (const { path, tag } of caches) {
    if (tag) await guest.mount(tag, await directory(path), { type: "virtiofs" });
    else await scratch(path, 0o1777);
  }
  await guest.enterRoot("/system");
}

/** Keeps the end of some output, to show with an error. */
function keep_tail() {
  const decoder = new TextDecoder();
  let text = "";
  return {
    add(chunk: Uint8Array) {
      text = (text + decoder.decode(chunk, { stream: true })).slice(-4096);
    },
    text: () => text,
    after: (message: string) => (text.trim() ? `${message}\n${text.trim()}` : message),
  };
}

/** A caller already streaming the log can report the summary alone. */
export class CommandFailure extends Error {
  readonly summary: string;

  constructor(step: Step, reason: string, tail: string) {
    const summary = `${step.label ?? step.argv[0]}: ${reason}`;
    super(tail ? `${summary}\n${tail}` : summary);
    this.summary = summary;
  }
}

const step_error = (step: Step, error: unknown) =>
  error instanceof CommandFailure
    ? error
    : new Error(
        `${step.label ?? step.argv[0]}: ${error instanceof Error ? error.message : error}`,
        { cause: error },
      );

/**
 * A guest sees the host's failures only as I/O errors. A command can carry on
 * after one with a wrong answer and still succeed, so they must fail the step.
 */
function watch_host() {
  const { promise: failed, reject } = Promise.withResolvers<never>();
  // It can fail while nothing waits for it.
  failed.catch(() => {});
  let first: Error | undefined;
  return {
    failed,
    first: () => first,
    /** `target`, noting each error of its methods that isn't an answer. */
    watch<T extends object>(
      target: T,
      what: string,
      is_answer = (_error: unknown, _method: string | symbol) => false,
    ): T {
      return new Proxy(target, {
        get(_, name) {
          const method: unknown = Reflect.get(target, name);
          if (typeof method !== "function") return method;
          return async (...args: unknown[]) => {
            try {
              return await method.apply(target, args);
            } catch (cause) {
              if (!is_answer(cause, name)) {
                const message = cause instanceof Error ? cause.message : cause;
                reject((first ??= new Error(`${what} failed: ${message}`, { cause })));
              }
              throw cause;
            }
          };
        },
      });
    },
  };
}

async function execute(step: Step, context: StepContext): Promise<Built> {
  const { store, scratch, trees, signal } = context;
  const host = watch_host();
  const source = host.watch(
    await disk(step.root, store, trees, signal),
    "reading the root from the store",
  );
  const { guestAgent } = await import("../guest/index.ts");
  const { blockDevice, bootMachine, consoleDevice, entropyDevice, fileSystemDevice, FSError } =
    await import("../machine/index.ts");
  const agent = guestAgent();
  const messages = keep_tail();
  const console_output = new WritableStream<Uint8Array>({ write: messages.add });
  const plugins = [
    agent,
    entropyDevice(),
    blockDevice(source),
    consoleDevice(null, console_output),
  ];
  // Two paths with one id are two mounts of one device. Machines share these
  // directories while they run, so they can't cache names or attributes.
  const tags = new Map<string, string>();
  // What a healthy directory answers. Any other error, such as a full or a
  // read-only disk, says something about the host.
  const errno = (code: ConstructorParameters<typeof FSError>[0]) => new FSError(code).errno;
  const answers = [
    errno("ENOENT"),
    errno("EEXIST"),
    errno("ENOTDIR"),
    errno("EISDIR"),
    errno("ENOTEMPTY"),
    errno("EINVAL"),
    errno("ENAMETOOLONG"),
    errno("ELOOP"),
    errno("ENOSYS"),
    errno("EOPNOTSUPP"),
  ];
  const is_answer = (error: unknown, method: string | symbol) =>
    error instanceof FSError &&
    (answers.includes(error.errno) ||
      // `test -x`, and `chown` by a host user who isn't root.
      (method === "access" && error.errno === errno("EACCES")) ||
      (method === "setattr" && error.errno === errno("EPERM")));
  if (scratch) {
    for (const id of new Set(step.caches.map(([, id]) => id))) {
      const tag = `scratch${tags.size}`;
      const fs = host.watch(await scratch.open(id), `scratch directory ${id}`, is_answer);
      plugins.push(fileSystemDevice(fs, { tag, cache: false }));
      tags.set(id, tag);
    }
  }
  const caches = step.caches.map(([path, id]) => ({ path, tag: tags.get(id) }));
  signal.throwIfAborted();
  // Scratch directories are the only host shares. There are no writable host
  // disks or network attachments.
  const machine = await bootMachine({ cpus: BUILD_CPUS, plugins });
  const stop = () => machine.close();
  signal.addEventListener("abort", stop);
  const stopped = machine.closed.then(
    () => Promise.reject(new Error("the machine stopped")),
    (cause) => Promise.reject(new Error(messages.after(`the machine failed: ${cause.message}`))),
  );
  stopped.catch(() => {});
  const run = async (): Promise<Captured> => {
    const guest = await agent.init(machine, { signal });
    await mount_root(guest, caches);
    const child = await guest.exec(step.argv, {
      cwd: step.cwd,
      env: Object.fromEntries(step.env),
    });
    const end = keep_tail();
    const drain = async (stream: ReadableStream<Uint8Array>) => {
      for await (const chunk of stream) {
        end.add(chunk);
        context.log(chunk);
      }
    };
    const [status] = await Promise.all([
      child.status,
      drain(child.stdout),
      drain(child.stderr),
      child.stdin.close(),
    ]);
    if (!status.success) {
      const reason =
        status.signal === null ? `exit code ${status.code}` : `signal ${status.signal}`;
      throw new CommandFailure(step, reason, end.text());
    }
    return capture(guest.fs, "/out", signal, { bytes: MAX_BYTES, entries: MAX_ENTRIES });
  };
  let output: Captured;
  try {
    signal.throwIfAborted();
    output = await Promise.race([run(), stopped, host.failed]);
  } catch (error) {
    // The connection can end a moment before the machine says why it stopped.
    if (error instanceof Error && error.name === "ProtocolError")
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 1000))]);
    throw host.first() ?? error;
  } finally {
    // The root is private and scratch writes go straight to the host, so
    // nothing needs flushing.
    signal.removeEventListener("abort", stop);
    machine.close();
    await machine.closed.catch(() => {});
  }
  signal.throwIfAborted();
  const failure = host.first();
  if (failure) throw failure;
  return store_output(output, context);
}

async function store_output(output: Captured, context: StepContext): Promise<Built> {
  switch (output.type) {
    case "file": {
      const blob = output.data;
      return {
        kind: "file",
        mode: output.mode,
        size: blob.size,
        hash: await context.store.put(blob),
        packs: [],
      };
    }
    case "symlink":
      return { kind: "symlink", target: output.target, packs: [] };
    case "directory":
      return context.ingest(packTree(output));
  }
}

// The machine ABI includes the agent, mount policy, environment and capture
// semantics. Bump on an observable change, and after a bug that could have made
// a wrong result, because the shared cache would keep it. The kernel is left out
// on purpose: a new one builds nothing again. Cache lookups need neither machine
// assets nor the runtime itself.
export const machine_executor: Executor = {
  identity: `lowland.machine/3;cpus=${BUILD_CPUS}`,
  async run(step, context) {
    try {
      return await execute(step, context);
    } catch (error) {
      context.signal.throwIfAborted();
      throw step_error(step, error);
    }
  },
};
