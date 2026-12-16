// SPDX-License-Identifier: MIT
//
// WebMCP site tools for one booted Lowland machine.
//
// This module only depends on a `GuestAgent` (exec/run/fs from
// `@lowland/guest`) and the page's `document.modelContext`. It does not import
// the kernel or the page, so it can move unchanged onto any embedding that can
// hand it a ready guest agent: the current live shell, `Linux.create()` from
// the single `lowland` package, or a docs-site demo.
//
// Three layers, each usable without the next:
//   createMachineTools()  plain tool objects: { name, description, inputSchema,
//                         annotations, execute }. Tests call execute directly.
//   registerSiteTools()   registers them with WebMCP until a signal aborts.
//   bindToolForms()       wires ordinary HTML forms to the same executes, for
//                         agents that drive the page without WebMCP.

const OUTPUT_LIMIT = 64 * 1024;
const READ_LIMIT = 1024 * 1024;
const WRITE_LIMIT = 8 * 1024 * 1024;
const LIST_LIMIT = 500;
const DEFAULT_TIMEOUT = 30;
const MAX_TIMEOUT = 600;
const MAX_BACKGROUND = 16;

const SCOPE =
  "Acts on the Lowland Linux machine running inside this browser tab (WebAssembly, no access to " +
  "the user's real computer or files). The machine and everything in it is discarded when the tab closes.";

/** Thrown for invalid tool input, so callers can tell it from guest failures. */
export class ToolInputError extends Error {
  name = "ToolInputError";
}

// Keep the first and last halves of a stream within a byte budget, so a
// chatty command neither exhausts page memory nor hides its final error.
class BoundedOutput {
  #head = [];
  #headBytes = 0;
  #tail = [];
  #tailBytes = 0;
  total = 0;

  constructor(limit) {
    this.half = limit / 2;
  }

  push(chunk) {
    this.total += chunk.byteLength;
    if (this.#headBytes < this.half) {
      const take = Math.min(chunk.byteLength, this.half - this.#headBytes);
      this.#head.push(chunk.subarray(0, take));
      this.#headBytes += take;
      chunk = chunk.subarray(take);
    }
    if (chunk.byteLength === 0) return;
    this.#tail.push(chunk);
    this.#tailBytes += chunk.byteLength;
    while (this.#tailBytes - this.#tail[0].byteLength >= this.half) {
      this.#tailBytes -= this.#tail.shift().byteLength;
    }
  }

  text() {
    const decoder = () => new TextDecoder("utf-8", { fatal: false });
    const head = decoder().decode(concat(this.#head));
    let tail = concat(this.#tail);
    const dropped = this.total - this.#headBytes - Math.min(tail.byteLength, this.half);
    if (dropped <= 0) return head + decoder().decode(tail);
    tail = tail.subarray(tail.byteLength - this.half);
    return `${head}\n[... ${dropped} bytes truncated ...]\n${decoder().decode(tail)}`;
  }

  get truncated() {
    return this.total > this.half * 2;
  }
}

function concat(chunks) {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

// Read a stream into a sink. The returned cancel() stops waiting: a
// backgrounded grandchild can keep a pipe open long after the process we
// started has exited or been killed.
function drain(stream, sink) {
  const reader = stream.getReader();
  const done = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sink.push(value);
    }
  })().catch(() => {});
  return { done, cancel: () => reader.cancel().catch(() => {}) };
}

// How long to keep collecting output after the process has ended.
const OUTPUT_GRACE_MS = 1000;

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text) {
  let binary;
  try {
    binary = atob(text);
  } catch {
    throw new ToolInputError("content is not valid base64");
  }
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

// Browsers are not required to validate tool input against inputSchema, and
// tool calls are untrusted, so every execute validates its own input.
function check(input, schema) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ToolInputError("input must be an object");
  }
  for (const key of Object.keys(input)) {
    if (!(key in schema.properties)) throw new ToolInputError(`unknown field: ${key}`);
  }
  for (const key of schema.required ?? []) {
    if (input[key] === undefined) throw new ToolInputError(`missing field: ${key}`);
  }
  for (const [key, rule] of Object.entries(schema.properties)) {
    const value = input[key];
    if (value === undefined) continue;
    const fail = (why) => {
      throw new ToolInputError(`${key} ${why}`);
    };
    switch (rule.type) {
      case "string":
        if (typeof value !== "string") fail("must be a string");
        if (rule.minLength && value.length < rule.minLength) fail("must not be empty");
        if (rule.maxLength && value.length > rule.maxLength)
          fail(`exceeds ${rule.maxLength} chars`);
        if (rule.pattern && !new RegExp(rule.pattern).test(value))
          fail(`must match ${rule.pattern}`);
        if (rule.enum && !rule.enum.includes(value)) fail(`must be one of ${rule.enum.join(", ")}`);
        break;
      case "integer":
        if (!Number.isInteger(value)) fail("must be an integer");
        if (rule.minimum !== undefined && value < rule.minimum) fail(`must be >= ${rule.minimum}`);
        if (rule.maximum !== undefined && value > rule.maximum) fail(`must be <= ${rule.maximum}`);
        break;
      case "boolean":
        if (typeof value !== "boolean") fail("must be a boolean");
        break;
      case "array":
        if (!Array.isArray(value)) fail("must be an array");
        if (value.length < (rule.minItems ?? 0)) fail(`needs at least ${rule.minItems} items`);
        if (rule.maxItems && value.length > rule.maxItems) fail(`exceeds ${rule.maxItems} items`);
        for (const item of value) {
          if (typeof item !== "string") fail("items must be strings");
          if (item.length > rule.items.maxLength)
            fail(`items exceed ${rule.items.maxLength} chars`);
        }
        break;
    }
  }
  return input;
}

const absolutePath = (description) => ({
  type: "string",
  description,
  minLength: 1,
  maxLength: 4096,
  pattern: "^/",
});

function describeError(error) {
  // SystemError from @lowland/guest carries the errno name as `code`.
  if (error?.name === "SystemError") return `${error.code ?? error.message}`;
  return error?.message ?? String(error);
}

/**
 * Creates the tool set for one ready guest agent.
 *
 * @param {object} options
 * @param {import("@lowland/guest").GuestAgent} options.guest  A guest agent whose machine has booted.
 * @param {() => object} [options.info]  Extra static facts for machine_info (cpus, boot mode, …).
 * @param {(entry: {tool: string, summary: string, phase: "start"|"ok"|"error", detail?: string}) => void} [options.onActivity]
 */
export function createMachineTools({ guest, info = () => ({}), onActivity = () => {} }) {
  let closed = false;
  const background = new Map();

  const guard = () => {
    if (closed)
      throw new Error(
        "this Lowland machine is no longer running; reload the page to boot a new one",
      );
  };

  const tool = (definition, summarize) => ({
    ...definition,
    async execute(input = {}, options = {}) {
      guard();
      check(input, definition.inputSchema);
      const summary = summarize(input);
      onActivity({ tool: definition.name, summary, phase: "start" });
      try {
        const result = await definition.run(input, options);
        onActivity({ tool: definition.name, summary, phase: "ok", detail: result.activity });
        delete result.activity;
        return result;
      } catch (error) {
        const message = describeError(error);
        onActivity({ tool: definition.name, summary, phase: "error", detail: message });
        if (error instanceof ToolInputError) throw error;
        throw new Error(`${definition.name} failed: ${message}`, { cause: error });
      }
    },
  });

  const run = tool(
    {
      name: "run",
      description:
        `Run a program on this machine and return its exit code, stdout and stderr. ${SCOPE} ` +
        "Side effects: whatever the program does inside the machine (files under /tmp, /root and the " +
        "writable overlay, network requests through the page). argv[0] is looked up on PATH; use " +
        '["sh", "-c", "..."] for pipes and redirections. Only BusyBox and apk are preinstalled; ' +
        "install more with apk add (apk search lists what exists, e.g. python, git, curl). " +
        "Output keeps the first and last 32 KiB of each " +
        "stream; anything between is replaced by a '[... N bytes truncated ...]' line. " +
        "The process is killed after timeout_seconds. With background: true the call returns the pid " +
        "immediately (for servers); inspect it with machine_info and end it with stop_process.",
      inputSchema: {
        type: "object",
        properties: {
          argv: {
            type: "array",
            description: 'Program and arguments, e.g. ["cc", "-o", "/tmp/hello", "/tmp/hello.c"].',
            items: { type: "string", maxLength: 65536 },
            minItems: 1,
            maxItems: 256,
          },
          cwd: absolutePath("Absolute working directory. Defaults to /tmp."),
          stdin: {
            type: "string",
            description: "UTF-8 text written to stdin, then closed.",
            maxLength: 1048576,
          },
          timeout_seconds: {
            type: "integer",
            description: `Kill the process after this many seconds. Default ${DEFAULT_TIMEOUT}, ignored with background.`,
            minimum: 1,
            maximum: MAX_TIMEOUT,
          },
          background: {
            type: "boolean",
            description: "Return immediately with the pid instead of waiting for exit.",
          },
        },
        required: ["argv"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      async run(
        { argv, cwd, stdin, timeout_seconds = DEFAULT_TIMEOUT, background: detach },
        { signal },
      ) {
        if (detach) {
          const running = [...background.values()].filter((p) => p.exit === undefined);
          if (running.length >= MAX_BACKGROUND) {
            throw new ToolInputError(
              `at most ${MAX_BACKGROUND} background processes; stop one first`,
            );
          }
        }
        const controller = new AbortController();
        const child = await guest.exec(argv, { cwd, signal: controller.signal });
        const stdout = new BoundedOutput(OUTPUT_LIMIT);
        const stderr = new BoundedOutput(OUTPUT_LIMIT);
        const pumps = [drain(child.stdout, stdout), drain(child.stderr, stderr)];
        const settle = async () => {
          const all = Promise.all(pumps.map((p) => p.done));
          await Promise.race([all, new Promise((r) => setTimeout(r, OUTPUT_GRACE_MS))]);
          for (const p of pumps) p.cancel();
        };
        // stdin is buffered host-side; don't wait for a process that never
        // reads it.
        const writer = child.stdin.getWriter();
        if (stdin) writer.write(new TextEncoder().encode(stdin)).catch(() => {});
        writer.close().catch(() => {});

        const finished = child.status.then(
          async (status) => {
            await settle();
            return { exit_code: status.code, signal: status.signal };
          },
          async () => {
            await settle();
            return { exit_code: null, signal: "SIGKILL" };
          },
        );
        const output = () => ({
          stdout: stdout.text(),
          stderr: stderr.text(),
          truncated: stdout.truncated || stderr.truncated,
        });

        if (detach) {
          const entry = { pid: child.pid, argv, controller, child, output, started: new Date() };
          entry.done = finished.then((result) => (entry.exit = result));
          background.set(child.pid, entry);
          return { pid: child.pid, running: true, activity: `pid ${child.pid} in background` };
        }

        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error("timeout"));
        }, timeout_seconds * 1000);
        const cancel = () => controller.abort(signal.reason);
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          const result = await finished;
          return {
            ...result,
            timed_out: timedOut,
            ...output(),
            activity: timedOut
              ? `timed out after ${timeout_seconds}s`
              : `exit ${result.exit_code ?? result.signal}`,
          };
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        }
      },
    },
    ({ argv, background: detach }) =>
      `${detach ? "(background) " : ""}${argv.map(shellQuote).join(" ")}`,
  );

  const readFile = tool(
    {
      name: "read_file",
      description:
        `Read a file on this machine. ${SCOPE} Read-only. Returns at most 1 MiB; 'truncated' says ` +
        "whether more exists. Use encoding 'base64' for binary files; utf-8 fails on invalid text.",
      inputSchema: {
        type: "object",
        properties: {
          path: absolutePath("Absolute path, e.g. /tmp/hello.c."),
          encoding: { type: "string", enum: ["utf-8", "base64"], description: "Default utf-8." },
        },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async run({ path, encoding = "utf-8" }) {
        const file = await guest.fs.open(path);
        try {
          const { size, isFile } = await file.stat();
          if (!isFile) throw new ToolInputError(`${path} is not a regular file`);
          const buffer = new Uint8Array(Math.min(size || READ_LIMIT, READ_LIMIT));
          let length = 0;
          while (length < buffer.length) {
            const n = await file.read(buffer.subarray(length));
            if (n === null || n === 0) break;
            length += n;
          }
          const bytes = buffer.subarray(0, length);
          const truncated =
            length === READ_LIMIT &&
            (size > READ_LIMIT || (await file.read(new Uint8Array(1))) !== null);
          let content;
          if (encoding === "base64") content = toBase64(bytes);
          else {
            try {
              content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            } catch {
              throw new ToolInputError(
                `${path} is not valid UTF-8; read it with encoding "base64"`,
              );
            }
          }
          return { path, size, encoding, truncated, content, activity: `${length} bytes` };
        } finally {
          await file.close().catch(() => {});
        }
      },
    },
    ({ path }) => path,
  );

  const writeFile = tool(
    {
      name: "write_file",
      description:
        `Create or overwrite a file on this machine, creating missing parent directories. ${SCOPE} ` +
        "Side effect: replaces the file's previous contents. System directories are read-only on the " +
        "live image; /tmp and /root are writable.",
      inputSchema: {
        type: "object",
        properties: {
          path: absolutePath("Absolute path to write."),
          content: {
            type: "string",
            description: "File contents, encoded per 'encoding'.",
            maxLength: WRITE_LIMIT * 2,
          },
          encoding: { type: "string", enum: ["utf-8", "base64"], description: "Default utf-8." },
          executable: { type: "boolean", description: "Set mode 0755 instead of 0644." },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      async run({ path, content, encoding = "utf-8", executable = false }) {
        const bytes =
          encoding === "base64" ? fromBase64(content) : new TextEncoder().encode(content);
        if (bytes.byteLength > WRITE_LIMIT) throw new ToolInputError("content exceeds 8 MiB");
        const parent = path.slice(0, path.lastIndexOf("/"));
        if (parent) await guest.fs.mkdir(parent, { recursive: true });
        await guest.fs.writeFile(path, bytes);
        await guest.fs.chmod(path, executable ? 0o755 : 0o644);
        return { path, bytes_written: bytes.byteLength, activity: `${bytes.byteLength} bytes` };
      },
    },
    ({ path }) => path,
  );

  const listDirectory = tool(
    {
      name: "list_directory",
      description:
        `List a directory on this machine with each entry's type and size. ${SCOPE} Read-only. ` +
        `Returns at most ${LIST_LIMIT} entries, sorted by name.`,
      inputSchema: {
        type: "object",
        properties: { path: absolutePath("Absolute directory path, e.g. /tmp.") },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async run({ path }) {
        const names = [];
        let truncated = false;
        for await (const entry of guest.fs.readDir(path)) {
          if (entry.name === "." || entry.name === "..") continue;
          if (names.length === LIST_LIMIT) {
            truncated = true;
            break;
          }
          names.push(entry);
        }
        names.sort((a, b) => (a.name < b.name ? -1 : 1));
        const base = path.endsWith("/") ? path : `${path}/`;
        const entries = await Promise.all(
          names.map(async ({ name, isFile, isDirectory, isSymlink }) => {
            const type = isDirectory
              ? "directory"
              : isSymlink
                ? "symlink"
                : isFile
                  ? "file"
                  : "other";
            const size = isFile
              ? await guest.fs.lstat(base + name).then(
                  (s) => s.size,
                  () => null,
                )
              : null;
            return { name, type, size };
          }),
        );
        return { path, entries, truncated, activity: `${entries.length} entries` };
      },
    },
    ({ path }) => path,
  );

  const stopProcess = tool(
    {
      name: "stop_process",
      description:
        `Send a signal to a process that run started with background: true on this machine, wait up ` +
        `to 5 seconds for it to exit, and return its final status and captured output. ${SCOPE} ` +
        "Side effect: terminates the process. Only pids started by this page's tools can be signalled.",
      inputSchema: {
        type: "object",
        properties: {
          pid: {
            type: "integer",
            description: "pid returned by run with background: true.",
            minimum: 1,
          },
          signal: {
            type: "string",
            enum: ["SIGTERM", "SIGINT", "SIGKILL"],
            description: "Default SIGTERM.",
          },
        },
        required: ["pid"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      async run({ pid, signal = "SIGTERM" }) {
        const entry = background.get(pid);
        if (!entry)
          throw new ToolInputError(`pid ${pid} was not started in the background by these tools`);
        if (entry.exit === undefined) await entry.child.kill(signal).catch(() => {});
        const exited = await Promise.race([entry.done, new Promise((r) => setTimeout(r, 5000))]);
        if (exited) background.delete(pid);
        return {
          pid,
          running: !exited,
          ...(exited ?? {}),
          ...entry.output(),
          activity: exited ? `exited ${exited.exit_code ?? exited.signal}` : "still running",
        };
      },
    },
    ({ pid, signal = "SIGTERM" }) => `${signal} ${pid}`,
  );

  const machineInfo = tool(
    {
      name: "machine_info",
      description:
        `Describe this machine: kernel, CPU count, memory, and background processes started by run ` +
        `(with the last 2 KiB of their output). ${SCOPE} Read-only.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async run() {
        const [uname, meminfo] = await Promise.all([
          guest.fs.readTextFile("/proc/version").catch(() => null),
          guest.fs.readTextFile("/proc/meminfo").catch(() => ""),
        ]);
        const kib = (key) =>
          Number(meminfo.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"))?.[1] ?? NaN);
        const tail = (text) => (text.length > 2048 ? `[...]${text.slice(-2048)}` : text);
        return {
          kernel: uname?.trim() ?? null,
          memory_total_mib: Math.round(kib("MemTotal") / 1024) || null,
          memory_available_mib: Math.round(kib("MemAvailable") / 1024) || null,
          ...info(),
          background_processes: [...background.values()].map((p) => {
            const { stdout, stderr } = p.output();
            return {
              pid: p.pid,
              argv: p.argv,
              running: p.exit === undefined,
              ...(p.exit ?? {}),
              stdout_tail: tail(stdout),
              stderr_tail: tail(stderr),
            };
          }),
        };
      },
    },
    () => "",
  );

  return {
    tools: [run, readFile, writeFile, listDirectory, stopProcess, machineInfo],
    /** Makes every later call fail cleanly and kills background processes. */
    close() {
      closed = true;
      for (const entry of background.values())
        entry.controller.abort(new Error("machine tools closed"));
      background.clear();
    },
  };
}

function shellQuote(arg) {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** The WebMCP registry this page exposes, or undefined without WebMCP. */
export function modelContext() {
  if (
    typeof document !== "undefined" &&
    typeof document.modelContext?.registerTool === "function"
  ) {
    return { context: document.modelContext, api: "document.modelContext" };
  }
  // Deprecated in Chromium; kept only for older builds and polyfills.
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.modelContext?.registerTool === "function"
  ) {
    return { context: navigator.modelContext, api: "navigator.modelContext" };
  }
  return undefined;
}

/**
 * Registers tools with WebMCP until `signal` aborts. Resolves to the API used
 * and the registered names, or `{ api: null }` when the page has no WebMCP.
 */
export async function registerSiteTools(tools, { signal } = {}) {
  const found = modelContext();
  if (!found) return { api: null, registered: [] };
  const { context, api } = found;
  const registered = [];
  for (const { name, description, inputSchema, annotations, execute } of tools) {
    if (signal?.aborted) break;
    // Current Chromium and ChatGPT take { signal } to unregister; older
    // implementations ignore it and expose unregisterTool(name) instead.
    await context.registerTool(
      { name, description, inputSchema, annotations, execute },
      { signal },
    );
    registered.push(name);
  }
  signal?.addEventListener(
    "abort",
    () => {
      if (typeof context.unregisterTool !== "function") return;
      for (const name of registered) {
        try {
          context.unregisterTool(name);
        } catch {
          // Already removed through the signal.
        }
      }
    },
    { once: true },
  );
  return { api, registered };
}

/**
 * Wires `<form data-machine-tool="name">` elements to the tool of that name.
 * Named form controls become input fields; `argv` may be given as a shell
 * `command` string instead, which runs through `sh -c`. The JSON result (or
 * error) is written to the form's `<output>`.
 */
export function bindToolForms(root, tools, { signal } = {}) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const form of root.querySelectorAll("form[data-machine-tool]")) {
    const tool = byName.get(form.dataset.machineTool);
    if (!tool) continue;
    const output = form.querySelector("output");
    for (const control of form.elements) control.disabled = false;
    form.addEventListener(
      "submit",
      async (event) => {
        event.preventDefault();
        const input = {};
        for (const [key, value] of new FormData(form)) {
          if (value === "") continue;
          if (key === "command") input.argv = ["sh", "-c", value];
          else if (key === "timeout_seconds") input[key] = Number(value);
          else input[key] = value;
        }
        output.value = "running…";
        output.dataset.state = "running";
        try {
          output.value = JSON.stringify(await tool.execute(input), null, 2);
          output.dataset.state = "ok";
        } catch (error) {
          output.value = `error: ${error.message}`;
          output.dataset.state = "error";
        }
      },
      { signal },
    );
  }
  signal?.addEventListener("abort", () => {
    for (const form of root.querySelectorAll("form[data-machine-tool]")) {
      for (const control of form.elements) control.disabled = true;
    }
  });
}
