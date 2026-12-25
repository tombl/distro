// SPDX-License-Identifier: MIT

import { type ImageDirectory, type ImageNode, writeImage } from "../erofs.ts";
import {
  type FileSystem,
  type GuestAgent,
  guestAgent,
  ProtocolError,
  SystemError,
} from "../guest/index.ts";
import {
  blockDevice,
  type BlockStorage,
  bootMachine,
  consoleDevice,
  entropyDevice,
} from "../machine/index.ts";
import type { Executor, Step } from "./build.ts";
import { limiter } from "./limiter.ts";

/** Where the agent mounts something in a root filesystem, or needs a directory to start. */
const MOUNT_POINTS = ["dev", "mnt", "proc", "run", "sys", "tmp"];
/** How many files to copy out at a time. Each needs a place among the guest's connections. */
const COPIES = 8;

/** Keeps the end of some output, to show with an error. */
function tail() {
  const decoder = new TextDecoder();
  let text = "";
  return {
    add(output: Uint8Array) {
      text = (text + decoder.decode(output, { stream: true })).slice(-4096);
    },
    after: (message: string) => (text.trim() ? `${message}\n${text.trim()}` : message),
  };
}

function image_storage(image: Blob): BlockStorage {
  // Slicing a blob goes through all the files it is made of, which can be
  // thousands. So do that once for each part of the disk.
  const PART = 1 << 20;
  const parts: Blob[] = [];
  return {
    capacity: image.size,
    async read(offset, target) {
      let done = 0;
      while (done < target.length) {
        const index = Math.floor((offset + done) / PART);
        const start = index * PART;
        const part = (parts[index] ??= image.slice(start, start + PART));
        const at = offset + done - start;
        const bytes = await part.slice(at, at + target.length - done).arrayBuffer();
        if (!bytes.byteLength) break;
        target.set(new Uint8Array(bytes), done);
        done += bytes.byteLength;
      }
      return done;
    },
  };
}

function root_disk({ label, root }: Step) {
  const entries = new Map(root.entries);
  // The agent would run it beside the command.
  if (entries.has("init")) throw new Error(`the root of ${label} has an /init`);
  const empty: ImageDirectory = { type: "directory", entries: new Map() };
  for (const name of MOUNT_POINTS) if (!entries.has(name)) entries.set(name, empty);
  return blockDevice(image_storage(writeImage({ ...root, entries }, { label: "LOWLAND_ROOT" })));
}

/** A directory whose entries aren't copied yet. */
interface Unread {
  readonly type: "unread";
  readonly mode: number;
  readonly names: readonly string[];
}

async function copy_out(fs: FileSystem, path: string): Promise<ImageNode> {
  const limit = limiter(COPIES);
  const copy = async (path: string): Promise<ImageNode> => {
    const found = await limit(async (): Promise<ImageNode | Unread> => {
      const info = await fs.lstat(path);
      if (info.isSymlink) return { type: "symlink", target: await fs.readLink(path) };
      const mode = info.mode & 0o7777;
      if (info.isDirectory) {
        const names: string[] = [];
        for await (const { name } of fs.readDir(path)) names.push(name);
        return { type: "unread", mode, names };
      }
      if (!info.isFile) throw new Error(`${path} is not a file, directory or symbolic link`);
      const contents = (await fs.readFile(path)) as Uint8Array<ArrayBuffer>;
      return { type: "file", mode, data: new Blob([contents]) };
    });
    if (found.type !== "unread") return found;
    const entries = found.names.map(async (name) => [name, await copy(`${path}/${name}`)] as const);
    return { type: "directory", mode: found.mode, entries: new Map(await Promise.all(entries)) };
  };
  return copy(path);
}

async function run_command(
  { exec, fs }: GuestAgent,
  { label, argv, env, cwd }: Step,
  log: (output: Uint8Array) => void,
) {
  const child = await exec(argv, { cwd, env });
  const end = tail();
  const read = async (stream: ReadableStream<Uint8Array>) => {
    for await (const output of stream) {
      end.add(output);
      log(output);
    }
  };
  const [status] = await Promise.all([
    child.status,
    read(child.stdout),
    read(child.stderr),
    child.stdin.close(),
  ]);
  if (!status.success) {
    const how = status.signal === null ? `code ${status.code}` : `signal ${status.signal}`;
    throw new Error(end.after(`${label} ended with ${how}`));
  }
  return copy_out(fs, "/out").catch((cause) => {
    if (cause instanceof SystemError && cause.code === "ENOENT")
      throw new Error(end.after(`${label} left nothing at /out`), { cause });
    throw cause;
  });
}

/**
 * Runs each command in a new Linux machine, which has the command's root
 * filesystem and nothing else: no network, and no files of the host.
 *
 * The command can write anywhere. What it writes is gone when it ends, apart
 * from `/out`. `/run` and `/tmp` are always empty at first. `PATH`, `HOME`
 * and `TMPDIR` have the defaults of `guest.exec()`.
 */
export function machineExecutor({ cpus = 4 }: { readonly cpus?: number } = {}): Executor {
  return {
    // Commands can see how many CPUs there are. Change the number when
    // anything else they see changes. A new kernel isn't a reason to build
    // everything again.
    identity: `machine 1 with ${cpus} CPUs`,
    async run(step, { signal, log }) {
      const agent = guestAgent();
      const messages = tail();
      const console_output = new WritableStream<Uint8Array>({ write: messages.add });
      const machine = await bootMachine({
        cpus,
        plugins: [agent, root_disk(step), entropyDevice(), consoleDevice(null, console_output)],
      });
      const stop = () => machine.close();
      signal.addEventListener("abort", stop);
      const stopped = machine.closed.then(
        () => Promise.reject(new Error(`the machine stopped while it ran ${step.label}`)),
        (cause) => {
          const what = `the machine failed while it ran ${step.label}: ${cause.message}`;
          throw new Error(messages.after(what), { cause });
        },
      );
      stopped.catch(() => {});
      try {
        signal.throwIfAborted();
        return await Promise.race([run_command(agent, step, log), stopped]);
      } catch (error) {
        signal.throwIfAborted();
        // The connection can end a moment before the machine says why it stopped.
        if (error instanceof ProtocolError)
          await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 1000))]);
        throw error;
      } finally {
        signal.removeEventListener("abort", stop);
        machine.close();
        await machine.closed.catch(() => {});
      }
    },
  };
}
