// dist/internal/assert.js
function assert(cond, message = "Assertation failed") {
  if (!cond)
    throw new Error(message);
}

// dist/machine/platform.js
function is_webkit(user_agent2) {
  return user_agent2.includes("AppleWebKit/") && !/Chrom(e|ium)\//.test(user_agent2);
}
function webkit_lacks_memory_fix(user_agent2) {
  if (!is_webkit(user_agent2))
    return false;
  const version = /\bVersion\/(\d+)(?:\.(\d+))?/.exec(user_agent2);
  if (!version)
    return true;
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major < 27 || major === 27 && minor < 3;
}
var user_agent = globalThis.navigator?.userAgent ?? "";
var web = {
  async load_wasm(url) {
    const response = await fetch(url);
    const module = await WebAssembly.compileStreaming(response.clone());
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { bytes, module };
  },
  worker_endpoint() {
    return self;
  },
  quit() {
    self.close();
  },
  // Browsers cap the address space a page reserves, and WebKit, which
  // reserves the whole maximum of every shared memory, fits only 15 memories
  // of 4 GiB, the maximum of most programs, into it, kernel included. WebKit
  // collects dead memories promptly, so this caps the memories a reused
  // worker pins by taking a long-lived thread before it collects them.
  held_memory_limit: { memories: 8, bytes: 256 * 2 ** 20 },
  // A burst of spawns reuses its spares within milliseconds.
  spare_memory_idle_ms: 1e3,
  memories_must_outlive_instances: webkit_lacks_memory_fix(user_agent),
  sleep_stops_collector: is_webkit(user_agent)
};
function node(getBuiltinModule2, process2) {
  const { readFile } = getBuiltinModule2("node:fs/promises");
  const { parentPort } = getBuiltinModule2("node:worker_threads");
  return {
    async load_wasm(url) {
      const bytes = await readFile(url);
      return { bytes, module: await WebAssembly.compile(bytes) };
    },
    worker_endpoint() {
      assert(parentPort, "not in a worker");
      return parentPort;
    },
    quit() {
      process2.exit(0);
    },
    // Address space is plentiful outside a browser, but V8 seldom collects
    // an idle worker, so the memories' pages bound the reuse.
    held_memory_limit: { memories: 256, bytes: 512 * 2 ** 20 },
    // Dropping a spare would free nothing until V8 collects it.
    spare_memory_idle_ms: Infinity,
    memories_must_outlive_instances: false,
    sleep_stops_collector: false
  };
}
var process = globalThis.process;
var getBuiltinModule = process?.getBuiltinModule;
var platform = getBuiltinModule && process ? node(getBuiltinModule, process) : web;

// dist/machine/instances.js
var live = 0;
var on_none = null;
var registry = new FinalizationRegistry(() => {
  if (--live === 0)
    on_none?.();
});
function outlive_instance(instance, ...memories) {
  if (!platform.memories_must_outlive_instances)
    return;
  live++;
  registry.register(instance, memories);
}
function allocate() {
  let left = 256 * 2 ** 20;
  let size = 64 * 2 ** 20;
  while (left > 0 && size >= 2 ** 16) {
    try {
      new ArrayBuffer(size).transfer(0);
      left -= size;
    } catch {
      size /= 4;
    }
  }
}
function after_instances(callback) {
  if (live === 0)
    return callback();
  let timeout;
  let calls = 0;
  const collect = () => {
    allocate();
    timeout = setTimeout(collect, ++calls < 50 ? 4 : 1e3);
  };
  on_none = () => {
    clearTimeout(timeout);
    on_none = null;
    callback();
  };
  collect();
}

// dist/machine/copy.js
var DIRECT = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  21,
  3,
  96,
  3,
  126,
  127,
  127,
  1,
  127,
  96,
  3,
  127,
  127,
  127,
  1,
  127,
  96,
  2,
  127,
  127,
  1,
  127,
  2,
  39,
  2,
  6,
  107,
  101,
  114,
  110,
  101,
  108,
  6,
  109,
  101,
  109,
  111,
  114,
  121,
  2,
  3,
  0,
  128,
  128,
  4,
  4,
  117,
  115,
  101,
  114,
  6,
  109,
  101,
  109,
  111,
  114,
  121,
  2,
  3,
  0,
  128,
  128,
  4,
  3,
  5,
  4,
  0,
  1,
  1,
  2,
  7,
  31,
  3,
  4,
  114,
  101,
  97,
  100,
  0,
  1,
  5,
  119,
  114,
  105,
  116,
  101,
  0,
  2,
  12,
  119,
  114,
  105,
  116,
  101,
  95,
  122,
  101,
  114,
  111,
  101,
  115,
  0,
  3,
  10,
  211,
  1,
  4,
  41,
  1,
  1,
  126,
  32,
  1,
  173,
  33,
  3,
  32,
  3,
  32,
  0,
  84,
  4,
  127,
  32,
  2,
  173,
  32,
  0,
  32,
  3,
  125,
  84,
  4,
  127,
  32,
  2,
  5,
  32,
  0,
  32,
  3,
  125,
  167,
  11,
  5,
  65,
  0,
  11,
  11,
  62,
  1,
  1,
  127,
  63,
  1,
  173,
  66,
  16,
  134,
  32,
  1,
  32,
  2,
  16,
  0,
  33,
  3,
  32,
  3,
  69,
  4,
  64,
  32,
  2,
  15,
  11,
  32,
  0,
  173,
  32,
  3,
  173,
  124,
  63,
  0,
  173,
  66,
  16,
  134,
  86,
  4,
  64,
  32,
  2,
  15,
  11,
  32,
  0,
  32,
  1,
  32,
  3,
  252,
  10,
  0,
  1,
  32,
  2,
  32,
  3,
  107,
  11,
  62,
  1,
  1,
  127,
  63,
  1,
  173,
  66,
  16,
  134,
  32,
  0,
  32,
  2,
  16,
  0,
  33,
  3,
  32,
  3,
  69,
  4,
  64,
  32,
  2,
  15,
  11,
  32,
  1,
  173,
  32,
  3,
  173,
  124,
  63,
  0,
  173,
  66,
  16,
  134,
  86,
  4,
  64,
  32,
  2,
  15,
  11,
  32,
  0,
  32,
  1,
  32,
  3,
  252,
  10,
  1,
  0,
  32,
  2,
  32,
  3,
  107,
  11,
  41,
  1,
  1,
  127,
  63,
  1,
  173,
  66,
  16,
  134,
  32,
  0,
  32,
  1,
  16,
  0,
  33,
  2,
  32,
  2,
  69,
  4,
  64,
  32,
  1,
  15,
  11,
  32,
  0,
  65,
  0,
  32,
  2,
  252,
  11,
  1,
  32,
  1,
  32,
  2,
  107,
  11
]);
var TRAMPOLINE = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  14,
  2,
  96,
  3,
  127,
  127,
  127,
  1,
  127,
  96,
  2,
  127,
  127,
  1,
  127,
  2,
  16,
  1,
  4,
  99,
  111,
  112,
  121,
  5,
  116,
  97,
  98,
  108,
  101,
  1,
  112,
  0,
  3,
  3,
  4,
  3,
  0,
  0,
  1,
  7,
  31,
  3,
  4,
  114,
  101,
  97,
  100,
  0,
  0,
  5,
  119,
  114,
  105,
  116,
  101,
  0,
  1,
  12,
  119,
  114,
  105,
  116,
  101,
  95,
  122,
  101,
  114,
  111,
  101,
  115,
  0,
  2,
  10,
  41,
  3,
  13,
  0,
  32,
  0,
  32,
  1,
  32,
  2,
  65,
  0,
  17,
  0,
  0,
  11,
  13,
  0,
  32,
  0,
  32,
  1,
  32,
  2,
  65,
  1,
  17,
  0,
  0,
  11,
  11,
  0,
  32,
  0,
  32,
  1,
  65,
  2,
  17,
  1,
  0,
  11
]);
var SHIM = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  14,
  2,
  96,
  3,
  127,
  127,
  127,
  1,
  127,
  96,
  2,
  127,
  127,
  1,
  127,
  2,
  40,
  3,
  2,
  106,
  115,
  4,
  114,
  101,
  97,
  100,
  0,
  0,
  2,
  106,
  115,
  5,
  119,
  114,
  105,
  116,
  101,
  0,
  0,
  2,
  106,
  115,
  12,
  119,
  114,
  105,
  116,
  101,
  95,
  122,
  101,
  114,
  111,
  101,
  115,
  0,
  1,
  7,
  31,
  3,
  4,
  114,
  101,
  97,
  100,
  0,
  0,
  5,
  119,
  114,
  105,
  116,
  101,
  0,
  1,
  12,
  119,
  114,
  105,
  116,
  101,
  95,
  122,
  101,
  114,
  111,
  101,
  115,
  0,
  2
]);
var direct_module = (() => {
  try {
    return new WebAssembly.Module(DIRECT);
  } catch {
    return null;
  }
})();
var trampoline_module = direct_module && new WebAssembly.Module(TRAMPOLINE);
var shim_module = direct_module && new WebAssembly.Module(SHIM);
function direct_copies(kernel_memory, user_memory) {
  if (!direct_module)
    return null;
  const instance = new WebAssembly.Instance(direct_module, {
    kernel: { memory: kernel_memory },
    user: { memory: user_memory }
  });
  outlive_instance(instance, kernel_memory, user_memory);
  return instance.exports;
}
var DIRECT_AFTER_COPIES = 16;
var KernelCopies = class _KernelCopies {
  /** What the kernel instance imports as user.read, user.write and user.write_zeroes. */
  imports;
  #kernel_memory;
  #table;
  #shim;
  #js = null;
  #copies = 0;
  /** Null where the engine lacks multi-memory. Copies start once bound. */
  static create(kernel_memory) {
    return direct_module ? new _KernelCopies(kernel_memory) : null;
  }
  constructor(kernel_memory) {
    this.#kernel_memory = kernel_memory;
    this.#table = new WebAssembly.Table({ initial: 3, element: "anyfunc" });
    this.imports = new WebAssembly.Instance(trampoline_module, {
      copy: { table: this.#table }
    }).exports;
    this.#shim = new WebAssembly.Instance(shim_module, {
      js: {
        read: (to, from, n) => this.#js.read(to, from, n),
        write: (to, from, n) => this.#js.write(to, from, n),
        write_zeroes: (to, n) => this.#js.write_zeroes(to, n)
      }
    }).exports;
    this.reset();
  }
  /** Copies with a task's JS copies, from its user memory's first copy. */
  bind(js) {
    this.#js = js;
    this.reset();
  }
  /** Lets go of the task's copies and the user memory of its direct copies. */
  unbind() {
    this.#js = null;
    this.reset();
  }
  #install(copies) {
    this.#table.set(0, copies.read);
    this.#table.set(1, copies.write);
    this.#table.set(2, copies.write_zeroes);
  }
  /**
   * Goes back to the JS copies, for a new user memory: the direct copies
   * hold the old one.
   */
  reset() {
    this.#copies = 0;
    this.#install(this.#shim);
  }
  /** Called by each JS copy, with the user memory it copied with. */
  copied(user_memory) {
    if (++this.#copies !== DIRECT_AFTER_COPIES)
      return;
    let direct;
    try {
      direct = direct_copies(this.#kernel_memory, user_memory);
    } catch {
      return;
    }
    if (direct)
      this.#install(direct);
  }
};

// dist/internal/endpoint.js
var as_error = (value, fallback) => value instanceof Error ? value : new Error(fallback);
var is_node_port = (endpoint2) => typeof MessagePort === "function" && endpoint2 instanceof MessagePort && typeof endpoint2.on === "function";
function listen_endpoint(endpoint2, handlers) {
  if (!is_node_port(endpoint2) && "addEventListener" in endpoint2) {
    const on_message2 = (event) => handlers.message(event.data);
    const on_message_error2 = (_event) => handlers.error?.(new Error("could not deserialize endpoint message"));
    const on_error2 = (event) => {
      event.preventDefault();
      handlers.error?.(as_error(event.error, event.message || "worker failed"));
    };
    endpoint2.addEventListener("message", on_message2);
    if (handlers.error) {
      endpoint2.addEventListener("messageerror", on_message_error2);
      endpoint2.addEventListener("error", on_error2);
    }
    return () => {
      endpoint2.removeEventListener("message", on_message2);
      if (handlers.error) {
        endpoint2.removeEventListener("messageerror", on_message_error2);
        endpoint2.removeEventListener("error", on_error2);
      }
    };
  }
  const on_message = (message) => handlers.message(message);
  const on_message_error = (error) => handlers.error?.(as_error(error, "could not deserialize endpoint message"));
  const on_error = (error) => handlers.error?.(as_error(error, "worker failed"));
  endpoint2.on("message", on_message);
  if (handlers.error) {
    endpoint2.on("messageerror", on_message_error);
    endpoint2.on("error", on_error);
  }
  return () => {
    endpoint2.off("message", on_message);
    if (handlers.error) {
      endpoint2.off("messageerror", on_message_error);
      endpoint2.off("error", on_error);
    }
  };
}
function post_endpoint(endpoint2, message, transfer) {
  endpoint2.postMessage(message, transfer);
}

// dist/machine/exec-cache.js
var EXEC_IMAGE_HANDLE = 0;
var EXEC_IMAGE_MINIMUM_PAGES = 2;
var EXEC_IMAGE_MAXIMUM_PAGES = 3;
var EXEC_IMAGE_WORDS = 5;

// dist/machine/nonzero-pages.js
var PAGE = 4096;
var PAGE_WORDS = PAGE / 4;
function nonzero_runs(memory, length) {
  if (length % PAGE !== 0 || length > memory.buffer.byteLength) {
    throw new RangeError("length must be a whole number of pages within the memory");
  }
  const words = new Int32Array(memory.buffer, 0, length / 4);
  const runs = [];
  let start2 = -1;
  for (let page = 0; page < words.length; page += PAGE_WORDS) {
    let nonzero = 0;
    for (let i = page, end = page + PAGE_WORDS; i < end && nonzero === 0; i += 8) {
      nonzero = words[i] | words[i + 1] | words[i + 2] | words[i + 3] | words[i + 4] | words[i + 5] | words[i + 6] | words[i + 7];
    }
    if (nonzero !== 0) {
      if (start2 < 0)
        start2 = page * 4;
    } else if (start2 >= 0) {
      runs.push([start2, page * 4 - start2]);
      start2 = -1;
    }
  }
  if (start2 >= 0)
    runs.push([start2, length - start2]);
  return runs;
}
function copy_nonzero_pages(source, destination, length) {
  const from = new Uint8Array(source.buffer, 0, length);
  for (const [start2, run] of nonzero_runs(source, length)) {
    destination.set(from.subarray(start2, start2 + run), start2);
  }
}

// dist/machine/scrub.js
var SCRUB = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  4,
  1,
  96,
  0,
  0,
  2,
  19,
  1,
  4,
  117,
  115,
  101,
  114,
  6,
  109,
  101,
  109,
  111,
  114,
  121,
  2,
  3,
  0,
  128,
  128,
  4,
  3,
  2,
  1,
  0,
  7,
  9,
  1,
  5,
  115,
  99,
  114,
  117,
  98,
  0,
  0,
  10,
  129,
  1,
  1,
  127,
  2,
  5,
  127,
  1,
  123,
  63,
  0,
  65,
  4,
  116,
  33,
  1,
  2,
  64,
  3,
  64,
  32,
  0,
  32,
  1,
  79,
  13,
  1,
  32,
  0,
  65,
  12,
  116,
  33,
  2,
  65,
  0,
  33,
  4,
  3,
  64,
  32,
  2,
  32,
  4,
  106,
  33,
  3,
  32,
  3,
  253,
  0,
  4,
  0,
  32,
  3,
  253,
  0,
  4,
  16,
  253,
  80,
  32,
  3,
  253,
  0,
  4,
  32,
  32,
  3,
  253,
  0,
  4,
  48,
  253,
  80,
  253,
  80,
  33,
  5,
  32,
  4,
  65,
  192,
  0,
  106,
  33,
  4,
  32,
  4,
  65,
  128,
  32,
  73,
  32,
  5,
  253,
  83,
  69,
  113,
  13,
  0,
  11,
  32,
  5,
  253,
  83,
  4,
  64,
  32,
  2,
  65,
  0,
  65,
  128,
  32,
  252,
  11,
  0,
  11,
  32,
  0,
  65,
  1,
  106,
  33,
  0,
  12,
  0,
  11,
  11,
  11
]);
var scrub_module;
var scrubs = /* @__PURE__ */ new WeakMap();
function zero_memory(memory) {
  if (scrub_module === void 0) {
    scrub_module = WebAssembly.validate(SCRUB) ? new WebAssembly.Module(SCRUB) : null;
  }
  if (!scrub_module)
    return zero_memory_in_js(memory);
  let scrub = scrubs.get(memory)?.deref();
  if (!scrub) {
    const instance = new WebAssembly.Instance(scrub_module, { user: { memory } });
    outlive_instance(instance, memory);
    scrub = instance.exports.scrub;
    scrubs.set(memory, new WeakRef(scrub));
  }
  scrub();
}
function zero_memory_in_js(memory) {
  memory.grow(0);
  const bytes = new Uint8Array(memory.buffer);
  for (const [start2, run] of nonzero_runs(memory, bytes.length))
    bytes.fill(0, start2, start2 + run);
}

// dist/machine/wasm_binary.js
var WasmParseError = class extends Error {
  constructor(message, offset) {
    super(`${message} at byte ${offset}`);
    this.name = "WasmParseError";
  }
};
var text_decoder = new TextDecoder("utf-8", { fatal: true });
var Cursor = class _Cursor {
  #bytes;
  #end;
  #offset;
  constructor(bytes, offset = 0, end = bytes.length) {
    this.#bytes = bytes;
    this.#offset = offset;
    this.#end = end;
  }
  get done() {
    return this.#offset === this.#end;
  }
  get offset() {
    return this.#offset;
  }
  byte() {
    if (this.#offset === this.#end)
      this.fail("unexpected end of module");
    return this.#bytes[this.#offset++];
  }
  u32() {
    return Number(this.#unsigned(32));
  }
  u64() {
    return this.#unsigned(64);
  }
  #unsigned(bits) {
    let value = 0n;
    const bytes = Math.ceil(bits / 7);
    for (let i = 0; i < bytes; i++) {
      const byte = this.byte();
      const payload = byte & 127;
      const remaining = bits - i * 7;
      if (remaining < 7 && payload >= 1 << remaining) {
        this.fail(`u${bits} LEB128 overflows`);
      }
      value |= BigInt(payload) << BigInt(i * 7);
      if (!(byte & 128))
        return value;
    }
    this.fail(`u${bits} LEB128 is too long`);
  }
  // Heap types can be type indices encoded as s33. Their value is immaterial
  // here, but consuming the complete, bounded encoding lets us skip table and
  // global imports without parsing unrelated type sections.
  signed33(first) {
    let byte = first;
    for (let i = 0; i < 5; i++) {
      const payload = byte & 127;
      const remaining = 33 - i * 7;
      if (!(byte & 128)) {
        if (remaining < 7) {
          const used = (1 << remaining) - 1;
          const unused = 127 ^ used;
          const sign = 1 << remaining - 1;
          const extension = payload & sign ? unused : 0;
          if ((payload & unused) !== extension) {
            this.fail("s33 LEB128 overflows");
          }
        }
        return;
      }
      if (i === 4)
        this.fail("s33 LEB128 is too long");
      byte = this.byte();
    }
  }
  span() {
    const length = this.u32();
    const start2 = this.#offset;
    const end = start2 + length;
    if (end > this.#end)
      this.fail("span extends past its section");
    this.#offset = end;
    return new _Cursor(this.#bytes, start2, end);
  }
  text() {
    try {
      return text_decoder.decode(this.view());
    } catch {
      return this.fail("name is not valid UTF-8");
    }
  }
  text_span() {
    return this.span().text();
  }
  view() {
    return this.#bytes.subarray(this.#offset, this.#end);
  }
  expect_done(what) {
    if (!this.done)
      this.fail(`trailing bytes in ${what}`);
  }
  fail(message) {
    throw new WasmParseError(message, this.#offset);
  }
};
function read_memory_type(bytes) {
  const flags = bytes.byte();
  if (flags & ~7)
    bytes.fail("unknown memory limits flags");
  const has_maximum = !!(flags & 1);
  const shared2 = !!(flags & 2);
  const address = flags & 4 ? "i64" : "i32";
  const read_limit = address === "i64" ? () => bytes.u64() : () => BigInt(bytes.u32());
  const minimum = read_limit();
  const maximum = has_maximum ? read_limit() : void 0;
  return { address, minimum, maximum, shared: shared2 };
}
function skip_reference_type(bytes) {
  const type = bytes.byte();
  if (type === 99 || type === 100) {
    bytes.signed33(bytes.byte());
  } else if (type < 105 || type > 116) {
    bytes.fail("invalid reference type");
  }
}
function skip_value_type(bytes) {
  const type = bytes.byte();
  if (type >= 123 && type <= 127)
    return;
  if (type === 99 || type === 100) {
    bytes.signed33(bytes.byte());
  } else if (type < 105 || type > 116) {
    bytes.fail("invalid value type");
  }
}
function skip_limits(bytes) {
  const flags = bytes.byte();
  if (flags & ~5)
    bytes.fail("unknown limits flags");
  const read_limit = flags & 4 ? () => bytes.u64() : () => bytes.u32();
  read_limit();
  if (flags & 1)
    read_limit();
}
function read_imports(bytes, imports) {
  const count = bytes.u32();
  for (let i = 0; i < count; i++) {
    const module = bytes.span();
    const name = bytes.span();
    switch (bytes.byte()) {
      case 0:
        bytes.u32();
        break;
      case 1:
        skip_reference_type(bytes);
        skip_limits(bytes);
        break;
      case 2:
        imports.push({
          module: module.text(),
          name: name.text(),
          type: read_memory_type(bytes)
        });
        break;
      case 3:
        skip_value_type(bytes);
        if (bytes.byte() > 1)
          bytes.fail("invalid global mutability");
        break;
      case 4:
        if (bytes.byte() !== 0)
          bytes.fail("unknown tag attribute");
        bytes.u32();
        break;
      default:
        bytes.fail("unknown import type");
    }
  }
  bytes.expect_done("import section");
}
function read_definitions(bytes, definitions) {
  const count = bytes.u32();
  for (let i = 0; i < count; i++)
    definitions.push(read_memory_type(bytes));
  bytes.expect_done("memory section");
}
function read_header(module) {
  const bytes = new Cursor(module);
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  for (const expected of header) {
    if (bytes.byte() !== expected)
      bytes.fail("invalid WebAssembly header");
  }
  return bytes;
}
function read_wasm_memories(module) {
  const bytes = read_header(module);
  const memories = { imports: [], definitions: [] };
  let saw_imports = false;
  let saw_definitions = false;
  while (!bytes.done) {
    const id = bytes.byte();
    const section = bytes.span();
    if (id === 2) {
      if (saw_imports)
        bytes.fail("duplicate import section");
      saw_imports = true;
      read_imports(section, memories.imports);
    } else if (id === 5) {
      if (saw_definitions)
        bytes.fail("duplicate memory section");
      saw_definitions = true;
      read_definitions(section, memories.definitions);
    }
  }
  return memories;
}
var value_type_names = {
  127: "i32",
  126: "i64",
  125: "f32",
  124: "f64",
  123: "v128"
};
function read_value_type(bytes) {
  const type = bytes.byte();
  const name = value_type_names[type];
  if (name)
    return name;
  if (type === 99 || type === 100) {
    bytes.signed33(bytes.byte());
  } else if (type < 105 || type > 116) {
    bytes.fail("invalid value type");
  }
  return "ref";
}
function read_storage_type(bytes) {
  const type = bytes.view()[0];
  if (type === 120 || type === 119)
    bytes.byte();
  else
    read_value_type(bytes);
  if (bytes.byte() > 1)
    bytes.fail("invalid field mutability");
}
function read_composite_type(bytes) {
  switch (bytes.byte()) {
    case 96: {
      const params = Array.from({ length: bytes.u32() }, () => read_value_type(bytes));
      const results = Array.from({ length: bytes.u32() }, () => read_value_type(bytes));
      return `${params.join(",")}->${results.join(",")}`;
    }
    case 95: {
      const count = bytes.u32();
      for (let i = 0; i < count; i++)
        read_storage_type(bytes);
      return null;
    }
    case 94:
      read_storage_type(bytes);
      return null;
    default:
      return bytes.fail("unknown composite type");
  }
}
function read_sub_type(bytes, types) {
  const form = bytes.view()[0];
  if (form === 80 || form === 79) {
    bytes.byte();
    const supertypes = bytes.u32();
    for (let i = 0; i < supertypes; i++)
      bytes.u32();
  }
  types.push(read_composite_type(bytes));
}
function read_types(bytes, types) {
  const count = bytes.u32();
  for (let i = 0; i < count; i++) {
    if (bytes.view()[0] === 78) {
      bytes.byte();
      const members = bytes.u32();
      for (let j = 0; j < members; j++)
        read_sub_type(bytes, types);
    } else {
      read_sub_type(bytes, types);
    }
  }
  bytes.expect_done("type section");
}
function read_wasm_function_imports(module) {
  const bytes = read_header(module);
  const types = [];
  const imports = [];
  while (!bytes.done) {
    const id = bytes.byte();
    const section = bytes.span();
    if (id === 1) {
      read_types(section, types);
    } else if (id === 2) {
      const count = section.u32();
      for (let i = 0; i < count; i++) {
        const module2 = section.text_span();
        const name = section.text_span();
        const kind = section.byte();
        switch (kind) {
          case 0: {
            const index = section.u32();
            imports.push({ module: module2, name, type: types[index] ?? null });
            break;
          }
          case 1:
            skip_reference_type(section);
            skip_limits(section);
            break;
          case 2:
            read_memory_type(section);
            break;
          case 3:
            skip_value_type(section);
            if (section.byte() > 1)
              section.fail("invalid global mutability");
            break;
          case 4:
            if (section.byte() !== 0)
              section.fail("unknown tag attribute");
            section.u32();
            break;
          default:
            section.fail("unknown import type");
        }
      }
      section.expect_done("import section");
      break;
    }
  }
  return imports;
}

// dist/machine/collection.js
var FIRST_MS = 20;
var FIRST_POLLS = 3;
var LAST_MS = 5e3;
function collection_polls(now) {
  const poll = (time) => new Float64Array(new ArrayBuffer(512)).fill(time);
  let last = poll(-Infinity);
  let polls = 0;
  return (waits) => {
    if (waits === 0)
      polls = 0;
    const time = now();
    if (time - last[0] >= FIRST_MS) {
      last = poll(time);
      if (waits > 0)
        polls++;
    }
    const distance = Math.min(FIRST_MS * 2 ** Math.max(0, polls - FIRST_POLLS + 1), LAST_MS);
    return Math.max(1, Math.ceil(last[0] + distance - time));
  };
}

// dist/machine/wasm.js
var supported_user_module_imports = /* @__PURE__ */ new Set([
  "env\0memory\0memory",
  "linux\0syscall\0function",
  "linux\0get_thread_area\0function",
  "linux\0copy_siginfo\0function"
]);
function user_word_number(word) {
  return typeof word === "bigint" ? Number(word) : word >>> 0;
}
function user_module_function_types(width) {
  return /* @__PURE__ */ new Map([
    ["linux\0syscall", `${Array(7).fill(width).join(",")}->${width}`],
    ["linux\0get_thread_area", `->${width}`],
    ["linux\0copy_siginfo", `${width}->i32`]
  ]);
}
function user_module_imports_supported(module, bytes, width) {
  const function_types = user_module_function_types(width);
  return WebAssembly.Module.imports(module).every(({ module: module2, name, kind }) => supported_user_module_imports.has(`${module2}\0${name}\0${kind}`)) && read_wasm_function_imports(bytes).every(({ module: module2, name, type }) => function_types.get(`${module2}\0${name}`) === type);
}
function allocate_shared_memory(initial_pages, preferred_maximum_pages, allocate2 = (descriptor) => new WebAssembly.Memory(descriptor)) {
  let maximum_pages = preferred_maximum_pages;
  for (; ; ) {
    try {
      return {
        memory: allocate2({
          initial: initial_pages,
          maximum: maximum_pages,
          shared: true
        }),
        maximum_pages
      };
    } catch (error) {
      const smaller_maximum = Math.max(initial_pages, Math.floor(maximum_pages / 2));
      if (!(error instanceof RangeError) || smaller_maximum >= maximum_pages) {
        throw error;
      }
      maximum_pages = smaller_maximum;
    }
  }
}
function memory_bytes(memory, address, length) {
  try {
    const buffer = memory.buffer;
    const view_length = length ?? buffer.byteLength - address;
    if (!Number.isSafeInteger(address) || !Number.isSafeInteger(view_length) || address < 0 || view_length < 0 || view_length > buffer.byteLength || address > buffer.byteLength - view_length) {
      return null;
    }
    return new Uint8Array(buffer, address, view_length);
  } catch {
    return null;
  }
}
var UserMemory = {
  /** A kernel thread, with no user context. */
  None: 0,
  /** A CLONE_VM thread, sharing the spawning worker's user context. */
  Share: 1,
  /** A fork, snapshotting the spawning worker's user context. */
  Copy: 2,
  /** The spawning worker's successor, running the image it is execing. */
  Exec: 3
};
var halt_trap = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from([
  // (module (func (export "trap") unreachable))
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  4,
  1,
  96,
  0,
  0,
  3,
  2,
  1,
  0,
  7,
  8,
  1,
  4,
  116,
  114,
  97,
  112,
  0,
  0,
  10,
  5,
  1,
  3,
  0,
  0,
  11
]))).exports.trap;
function create_halt_error(label) {
  try {
    halt_trap();
  } catch (error) {
    const trap = error;
    trap.message = label;
    return trap;
  }
  throw new Error("halt trap returned");
}
var HALT_KERNEL = create_halt_error("halt kernel");
function uncatchable(error) {
  const trap = create_halt_error(error instanceof Error ? error.message : String(error));
  trap.cause = error;
  return trap;
}
var time_origin = performance.timeOrigin;
var worker_waits = () => platform.sleep_stops_collector ? collection_polls(() => performance.now()) : () => -1;
function kernel_imports({ is_worker, memory, spawn_worker, boot_console_write, boot_console_close, terminate_machine, run_on_main, get_user_context, halt_worker, exec_cache_drop }) {
  return {
    breakpoint: () => {
      debugger;
    },
    halt_worker: () => {
      if (!is_worker)
        throw new Error("Halt called in main thread");
      halt_worker();
      throw HALT_KERNEL;
    },
    terminate_machine: (reason) => {
      if (!is_worker) {
        throw new Error("Machine termination called in main thread");
      }
      terminate_machine(reason);
      throw HALT_KERNEL;
    },
    boot_console_write: (msg, len) => {
      const address = msg >>> 0;
      const length = len >>> 0;
      boot_console_write(new Uint8Array(memory.buffer, address, length).slice().buffer);
    },
    boot_console_close,
    exec_cache_drop: (handle) => exec_cache_drop(handle >>> 0),
    return_address: (_level) => {
      return 0;
    },
    get_now_usec: () => {
      return Math.round((performance.now() + time_origin) * 200) * 5;
    },
    next_wait_ms: worker_waits(),
    get_stacktrace: (buf, size) => {
      const address = buf >>> 0;
      const capacity = size >>> 0;
      const trace = new TextEncoder().encode(new Error().stack?.split("\n").slice(5).join("\n"));
      if (trace.byteLength > capacity && capacity >= 3) {
        trace[capacity - 1] = 46;
        trace[capacity - 2] = 46;
        trace[capacity - 3] = 46;
      }
      new Uint8Array(memory.buffer).set(trace.subarray(0, capacity), address);
    },
    spawn_worker: (fn, arg, comm, comm_len, user_memory, wait) => {
      const comm_address = comm >>> 0;
      const comm_length = comm_len >>> 0;
      const name = new TextDecoder().decode(new Uint8Array(memory.buffer, comm_address, comm_length).slice());
      switch (user_memory) {
        case UserMemory.None:
          return spawn_worker(fn, arg, name, user_memory, null, null);
        case UserMemory.Exec:
          if (!wait)
            return -22;
          return spawn_worker(fn, arg, name, user_memory, null, wait >>> 0);
        case UserMemory.Share:
        case UserMemory.Copy: {
          const context = get_user_context();
          if (!context)
            return -22;
          if (user_memory === UserMemory.Share) {
            return spawn_worker(fn, arg, name, user_memory, context, null);
          }
          if (!wait)
            return -22;
          return spawn_worker(fn, arg, name, user_memory, context, wait >>> 0);
        }
        default:
          return -22;
      }
    },
    run_on_main
  };
}

// dist/machine/worker.js
var EXEC_HANDOFF = 0;
var HANDOFF_WAIT = 0;
var HANDOFF_RUN = 1;
var HANDOFF_ABORT = 2;
var HALT_USER = create_halt_error("halt user");
var unavailable = () => {
  throw new Error("not available on worker thread");
};
var endpoint = platform.worker_endpoint();
var postMessage = (message, transfer) => post_endpoint(endpoint, message, transfer);
function quit() {
  prewarmed = null;
  received = null;
  drop_spare();
  after_instances(() => {
    postMessage({ type: "worker_exit" });
    platform.quit();
  });
}
var thread_ended = false;
var held = /* @__PURE__ */ new Set();
var tracked = /* @__PURE__ */ new WeakSet();
var report_collections = false;
var report_queued = false;
var collection = new FinalizationRegistry((ref) => {
  held.delete(ref);
  if (!report_collections || report_queued)
    return;
  report_queued = true;
  queueMicrotask(() => {
    report_queued = false;
    if (report_collections)
      postMessage({ type: "worker_held", ...holding() });
  });
});
function track(memory) {
  if (tracked.has(memory))
    return;
  tracked.add(memory);
  const ref = new WeakRef(memory);
  held.add(ref);
  collection.register(memory, ref);
}
var allocated = /* @__PURE__ */ new WeakSet();
var shared = /* @__PURE__ */ new WeakSet();
var spare = null;
var spare_timeout;
var SPARE_MAXIMUM_BYTES = 32 * 2 ** 20;
function keep_spare(context) {
  if (!context)
    return;
  const { memory, maximum_pages } = context;
  if (!allocated.has(memory) || shared.has(memory))
    return;
  if (memory.buffer.byteLength > SPARE_MAXIMUM_BYTES)
    return;
  try {
    zero_memory(memory);
  } catch {
    return;
  }
  spare = { memory, maximum_pages };
}
function drop_spare() {
  clearTimeout(spare_timeout);
  spare = null;
}
function allocate_user_memory(initial_pages, maximum_pages) {
  const reused = spare;
  spare = null;
  const pages = reused ? reused.memory.buffer.byteLength / 65536 : 0;
  if (reused?.maximum_pages === maximum_pages && pages <= initial_pages) {
    try {
      if (pages < initial_pages)
        reused.memory.grow(initial_pages - pages);
      return reused;
    } catch {
    }
  }
  const allocated_memory = allocate_shared_memory(initial_pages, maximum_pages);
  track(allocated_memory.memory);
  allocated.add(allocated_memory.memory);
  return allocated_memory;
}
function holding() {
  const memories = [];
  for (const ref of held) {
    const memory = ref.deref();
    if (!memory) {
      held.delete(ref);
      continue;
    }
    memory.grow(0);
    memories.push([memory_id(memory), memory.buffer.byteLength]);
  }
  return { memories, spare: spare && memory_id(spare.memory) };
}
function offer(kernel) {
  thread_ended = false;
  kernel.unbind();
  prewarmed = kernel;
  report_collections = true;
  postMessage({ type: "worker_idle", ...holding(), exec_handles: [...exec_modules.keys()] });
}
var WASM_EXEC_PREPARE_SUCCESSOR = 1;
var exec_modules = /* @__PURE__ */ new Map();
function update_exec_modules(handles, added) {
  const current = new Set(handles);
  for (const handle of exec_modules.keys()) {
    if (!current.has(handle))
      exec_modules.delete(handle);
  }
  for (const [handle, module] of added)
    exec_modules.set(handle, module);
}
function user_imports({ kernel_memory, get_kernel_instance, copies, context, copied }) {
  const WASM_HANDLER_ESCAPED = 1;
  let instance = null;
  let pending_module_bytes = null;
  let pending_image = null;
  let pending_context = null;
  let pending_instance = null;
  let context_is_copy = copied;
  let pending_reuse = null;
  let successor = null;
  const siginfo_copy_results = [];
  let escape = null;
  function run_handler(handler) {
    try {
      handler();
      return true;
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception))
        throw error;
      escape = { error };
      return false;
    }
  }
  let kernel_view = new Uint8Array(0);
  let user_view_memory = null;
  let user_view = new Uint8Array(0);
  function kernel_bytes(end) {
    if (end > kernel_view.length)
      kernel_view = new Uint8Array(kernel_memory.buffer);
    return kernel_view;
  }
  function user_bytes(memory, end) {
    if (memory !== user_view_memory || end > user_view.length) {
      user_view_memory = memory;
      user_view = new Uint8Array(memory.buffer);
    }
    return user_view;
  }
  function user_extent(user, address, length) {
    return address < user.length ? Math.min(length, user.length - address) : 0;
  }
  const SMALL_COPY = 64;
  function copy_bytes(to, destination, from, source, length) {
    if (length <= SMALL_COPY) {
      for (let i = 0; i < length; i++)
        to[destination + i] = from[source + i];
    } else {
      to.set(from.subarray(source, source + length), destination);
    }
  }
  function user_atomic_word(uaddr) {
    const address = uaddr >>> 0;
    if (!context || (address & 3) !== 0)
      return null;
    const bytes = memory_bytes(context.memory, address, Int32Array.BYTES_PER_ELEMENT);
    return bytes ? new Int32Array(bytes.buffer, bytes.byteOffset, 1) : null;
  }
  function write_kernel_u32(addr, value) {
    const bytes = memory_bytes(kernel_memory, addr >>> 0, Uint32Array.BYTES_PER_ELEMENT);
    if (!bytes)
      return false;
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(0, value, true);
    return true;
  }
  const js_copies = {
    read(to, from, n) {
      const length = n >>> 0;
      if (!context)
        return length;
      copies?.copied(context.memory);
      const destination = to >>> 0;
      const source = from >>> 0;
      const user = user_bytes(context.memory, source + length);
      const copied2 = user_extent(user, source, length);
      const kernel = kernel_bytes(destination + copied2);
      if (destination + copied2 > kernel.length)
        return length;
      copy_bytes(kernel, destination, user, source, copied2);
      return length - copied2;
    },
    write(to, from, n) {
      const length = n >>> 0;
      if (!context)
        return length;
      copies?.copied(context.memory);
      const destination = to >>> 0;
      const source = from >>> 0;
      const user = user_bytes(context.memory, destination + length);
      const copied2 = user_extent(user, destination, length);
      const kernel = kernel_bytes(source + copied2);
      if (source + copied2 > kernel.length)
        return length;
      copy_bytes(user, destination, kernel, source, copied2);
      return length - copied2;
    },
    write_zeroes(to, n) {
      const length = n >>> 0;
      if (!context)
        return length;
      copies?.copied(context.memory);
      const address = to >>> 0;
      const user = user_bytes(context.memory, address + length);
      const cleared = user_extent(user, address, length);
      if (cleared <= SMALL_COPY) {
        for (let i = address, end = address + cleared; i < end; i++)
          user[i] = 0;
      } else {
        user.fill(0, address, address + cleared);
      }
      return length - cleared;
    }
  };
  function call_start() {
    assert(instance);
    const { _start } = instance.exports;
    assert(typeof _start === "function", "_start not found");
    _start();
    throw new Error("_start reached the end without exiting");
  }
  let call_entry = call_start;
  function instantiate(context2) {
    const kernel_instance = get_kernel_instance();
    let created = null;
    created = new WebAssembly.Instance(context2.module, {
      env: { memory: context2.memory },
      linux: {
        // A direct wasm-to-wasm link with no JS frame. The kernel calls
        // user.unwind when an exec in place replaced this instance.
        syscall: kernel_instance.exports.syscall,
        get_thread_area: kernel_instance.exports.get_thread_area,
        copy_siginfo: (to) => {
          const result = kernel_instance.exports.copy_siginfo(to);
          if (instance !== created)
            return result;
          const current = siginfo_copy_results.length - 1;
          if (current >= 0)
            siginfo_copy_results[current] = result;
          return result;
        }
      }
    });
    outlive_instance(created, context2.memory);
    return created;
  }
  function release_successor(state) {
    if (!successor)
      return;
    Atomics.store(successor, EXEC_HANDOFF, state);
    Atomics.notify(successor, EXEC_HANDOFF);
    successor = null;
  }
  function guest_safe(error) {
    if (error === HALT_USER || error === HALT_KERNEL)
      return error;
    if (error instanceof WebAssembly.Exception)
      return error;
    return uncatchable(error);
  }
  function user_function(fn, length, message = "Invalid function signature") {
    assert(instance);
    const { __indirect_function_table } = instance.exports;
    assert(__indirect_function_table instanceof WebAssembly.Table, "Invalid function table");
    const f = __indirect_function_table.get(user_word_number(fn));
    assert(typeof f === "function" && f.length === length, message);
    return f;
  }
  return {
    get context() {
      return context;
    },
    prepare() {
      if (context)
        instance = instantiate(context);
    },
    take_exec_image() {
      const image = pending_image;
      pending_image = null;
      return image;
    },
    set_successor(control) {
      assert(!successor, "exec successor already spawned");
      successor = control;
    },
    imports: {
      // program management:
      compile_begin(size) {
        pending_module_bytes = null;
        pending_image = null;
        pending_context = null;
        pending_instance = null;
        pending_reuse = null;
        try {
          pending_module_bytes = new Uint8Array(size >>> 0);
          return 0;
        } catch {
          return -12;
        }
      },
      compile_write(buf, offset, size) {
        const source = buf >>> 0;
        const destination = offset >>> 0;
        const length = size >>> 0;
        const kernel_buffer = kernel_memory.buffer;
        if (!pending_module_bytes || source > kernel_buffer.byteLength - length || destination > pending_module_bytes.length - length) {
          return -22;
        }
        pending_module_bytes.set(new Uint8Array(kernel_buffer, source, length), destination);
        return 0;
      },
      compile_end(maximum_memory_pages, image) {
        const bytes = pending_module_bytes;
        pending_module_bytes = null;
        if (!bytes)
          return -22;
        const rlimit_pages = maximum_memory_pages >>> 0;
        let module;
        let minimum;
        let declared_maximum;
        let maximum;
        try {
          const memories = read_wasm_memories(bytes);
          const memory_import = memories.imports[0];
          if (memories.definitions.length !== 0 || memories.imports.length !== 1 || !memory_import || memory_import.module !== "env" || memory_import.name !== "memory" || memory_import.type.address !== "i32" || !memory_import.type.shared || memory_import.type.maximum === void 0) {
            return -8;
          }
          module = new WebAssembly.Module(bytes);
          if (!user_module_imports_supported(module, bytes, memory_import.type.address)) {
            return -8;
          }
          minimum = Number(memory_import.type.minimum);
          declared_maximum = Number(memory_import.type.maximum);
          maximum = Math.min(declared_maximum, rlimit_pages);
        } catch {
          return -8;
        }
        if (maximum < minimum)
          return -12;
        pending_image = { module, cached: null, minimum_pages: minimum, maximum_pages: maximum };
        if (image) {
          const words = new Int32Array(kernel_memory.buffer, image >>> 0, EXEC_IMAGE_WORDS);
          words[EXEC_IMAGE_MINIMUM_PAGES] = minimum;
          words[EXEC_IMAGE_MAXIMUM_PAGES] = declared_maximum;
          const handle = words[EXEC_IMAGE_HANDLE] >>> 0;
          exec_modules.set(handle, module);
          postMessage({
            type: "exec_cache_put",
            handle,
            module,
            image: image >>> 0
          });
        }
        return 0;
      },
      exec_cached(handle, minimum_pages, maximum_pages) {
        pending_image = {
          module: null,
          cached: handle >>> 0,
          minimum_pages: minimum_pages >>> 0,
          maximum_pages: maximum_pages >>> 0
        };
      },
      compile_abort() {
        pending_module_bytes = null;
        pending_image = null;
        pending_context = null;
        pending_instance = null;
        pending_reuse = null;
        release_successor(HANDOFF_ABORT);
      },
      exec_handoff() {
        assert(successor, "exec handoff without a successor");
        release_successor(HANDOFF_RUN);
        thread_ended = true;
        throw HALT_KERNEL;
      },
      exec_prepare() {
        const image = pending_image;
        if (!image)
          return -22;
        if (!image.module) {
          const module = exec_modules.get(image.cached);
          if (!module)
            return WASM_EXEC_PREPARE_SUCCESSOR;
          image.module = module;
          image.cached = null;
        }
        if (context_is_copy) {
          assert(context, "COPY clone without a context");
          if (context.maximum_pages !== image.maximum_pages) {
            return WASM_EXEC_PREPARE_SUCCESSOR;
          }
          pending_image = null;
          pending_reuse = image;
          return 0;
        }
        pending_image = null;
        let next;
        try {
          next = {
            module: image.module,
            ...allocate_user_memory(image.minimum_pages, image.maximum_pages)
          };
        } catch {
          return -12;
        }
        try {
          pending_instance = instantiate(next);
        } catch {
          return -8;
        }
        pending_context = next;
        return 0;
      },
      exec_instantiate() {
        exec_modules.clear();
        copies?.reset();
        if (pending_reuse) {
          assert(context, "exec in place reuse without a context");
          const image = pending_reuse;
          pending_reuse = null;
          context_is_copy = false;
          const { memory, maximum_pages } = context;
          context = { module: image.module, memory, maximum_pages };
          instance = null;
          escape = null;
          call_entry = call_start;
          try {
            zero_memory(memory);
            const pages = memory.buffer.byteLength / 65536;
            if (pages < image.minimum_pages)
              memory.grow(image.minimum_pages - pages);
            instance = instantiate(context);
          } catch {
            return -8;
          }
          return 0;
        }
        assert(pending_context && pending_instance, "exec in place without a prepared image");
        context = pending_context;
        instance = pending_instance;
        pending_context = null;
        pending_instance = null;
        escape = null;
        call_entry = call_start;
        return 0;
      },
      unwind() {
        throw HALT_USER;
      },
      call() {
        try {
          call_entry();
        } catch (error) {
          if (error === HALT_USER)
            return 1;
          if (error === HALT_KERNEL)
            throw error;
          console.error("error running user module:", error);
        }
        return 0;
      },
      switch_entry(fn, arg) {
        assert(context);
        call_entry = () => {
          user_function(fn, 1)(arg);
          console.warn("thread entrypoint reached the end without exiting");
        };
      },
      rethrow() {
        assert(escape, "no signal handler escape to rethrow");
        const { error } = escape;
        escape = null;
        throw error;
      },
      // signal handling:
      // Signal handlers run on top of the interrupted guest's frames, so a
      // bad handler must not surface there as a catchable error.
      call_signal_handler(fn, sig) {
        try {
          const f = user_function(fn, 1);
          return run_handler(() => f(sig)) ? 0 : WASM_HANDLER_ESCAPED;
        } catch (error) {
          throw guest_safe(error);
        }
      },
      call_siginfo_handler(trampoline, fn, sig) {
        siginfo_copy_results.push(null);
        let halted = false;
        try {
          try {
            const f = user_function(trampoline, 2, "Invalid siginfo trampoline");
            if (!run_handler(() => f(fn, sig)))
              return WASM_HANDLER_ESCAPED;
          } catch (error) {
            throw guest_safe(error);
          }
          return siginfo_copy_results.at(-1) ?? -22;
        } catch (error) {
          halted = error === HALT_KERNEL;
          throw error;
        } finally {
          try {
            if (!halted)
              get_kernel_instance().exports.clear_siginfo();
          } finally {
            siginfo_copy_results.pop();
          }
        }
      },
      // memory:
      ...js_copies,
      futex_atomic_op(oldval, uaddr, op, oparg) {
        const word = user_atomic_word(uaddr);
        if (!word)
          return -14;
        let old;
        switch (op) {
          case 0:
            old = Atomics.exchange(word, 0, oparg);
            break;
          case 1:
            old = Atomics.add(word, 0, oparg);
            break;
          case 2:
            old = Atomics.or(word, 0, oparg);
            break;
          case 3:
            old = Atomics.and(word, 0, ~oparg);
            break;
          case 4:
            old = Atomics.xor(word, 0, oparg);
            break;
          default:
            return -38;
        }
        return write_kernel_u32(oldval, old) ? 0 : -14;
      },
      futex_atomic_cmpxchg(oldval, uaddr, expected, replacement) {
        const word = user_atomic_word(uaddr);
        if (!word)
          return -14;
        const old = Atomics.compareExchange(word, 0, expected, replacement);
        return write_kernel_u32(oldval, old) ? 0 : -14;
      }
    }
  };
}
function take_user_context(init, user) {
  const { copy, exec } = init;
  if (exec) {
    assert(!user && !copy, "exec successor with a user context");
    assert(exec.module, "exec successor without its image");
    try {
      return {
        module: exec.module,
        ...allocate_user_memory(exec.minimum_pages, exec.maximum_pages)
      };
    } catch {
      return void 0;
    }
  }
  if (!user) {
    assert(!copy, "user memory copy without a user context");
    return null;
  }
  user.memory.grow(0);
  track(user.memory);
  if (!copy)
    return user;
  try {
    const source = memory_bytes(user.memory, 0);
    if (!source)
      throw new RangeError("invalid source memory");
    const copied = allocate_user_memory(source.byteLength / 65536, user.maximum_pages);
    const destination = memory_bytes(copied.memory, 0, source.byteLength);
    if (!destination)
      throw new RangeError("invalid destination memory");
    copy_nonzero_pages(user.memory, destination, source.byteLength);
    return { module: user.module, ...copied };
  } catch {
    return void 0;
  }
}
function report_spawn(memory, wait, status, instance) {
  const words = new Int32Array(memory.buffer, wait >>> 0, 2);
  const irq = words[1];
  Atomics.store(words, 0, status);
  if (instance)
    instance.exports.trigger_irq(irq);
  else
    postMessage({ type: "trigger_irq", irq });
}
var USER_IMPORT_ARITY = {
  compile_begin: 1,
  compile_write: 3,
  compile_end: 2,
  exec_cached: 3,
  compile_abort: 0,
  exec_handoff: 0,
  exec_prepare: 0,
  exec_instantiate: 0,
  unwind: 0,
  call: 0,
  switch_entry: 2,
  call_signal_handler: 2,
  rethrow: 0,
  call_siginfo_handler: 3,
  read: 3,
  write: 3,
  write_zeroes: 2,
  futex_atomic_op: 4,
  futex_atomic_cmpxchg: 4
};
function forwarder(cell, arity) {
  switch (arity) {
    case 0:
      return () => cell.f();
    case 1:
      return (a) => cell.f(a);
    case 2:
      return (a, b) => cell.f(a, b);
    case 3:
      return (a, b, c) => cell.f(a, b, c);
    case 4:
      return (a, b, c, d) => cell.f(a, b, c, d);
    default:
      throw new Error(`no forwarder for ${arity} arguments`);
  }
}
function create_kernel(vmlinux, memory) {
  let user = null;
  const current = () => {
    assert(user, "kernel instance without a thread");
    return user;
  };
  const copies = KernelCopies.create(memory);
  const unbound = () => {
    throw new Error("kernel instance without a thread");
  };
  const cells = /* @__PURE__ */ new Map();
  const forwarded = {};
  for (const [name, arity] of Object.entries(USER_IMPORT_ARITY)) {
    const cell = { f: unbound };
    cells.set(name, cell);
    forwarded[name] = forwarder(cell, arity);
  }
  const instance = new WebAssembly.Instance(vmlinux, worker_imports(memory, current, {
    ...forwarded,
    ...copies?.imports
  }));
  outlive_instance(instance, memory);
  return {
    memory,
    instance,
    copies,
    bind(next) {
      user = next;
      for (const [name, cell] of cells)
        cell.f = next.imports[name];
      copies?.bind(next.imports);
    },
    unbind() {
      user = null;
      for (const cell of cells.values())
        cell.f = unbound;
      copies?.unbind();
    }
  };
}
var prewarmed = null;
var machine = null;
var received = null;
var memory_ids = /* @__PURE__ */ new WeakMap();
var memory_id_prefix = Array.from(crypto.getRandomValues(new Uint32Array(2)), (word) => word.toString(36)).join("");
var next_memory_id = 0;
function receive_memory(id, memory) {
  memory_ids.set(memory, id);
  received = { id, memory };
}
function memory_id(memory) {
  let id = memory_ids.get(memory);
  if (id === void 0) {
    id = `${memory_id_prefix}:${next_memory_id++}`;
    memory_ids.set(memory, id);
  }
  return id;
}
function prewarm({ vmlinux, memory, exec_modules: modules }) {
  machine = { vmlinux, memory };
  update_exec_modules(modules.map(([handle]) => handle), modules);
  memory.grow(0);
  try {
    prewarmed = create_kernel(vmlinux, memory);
  } catch {
  }
}
function start(init, user_context) {
  const { fn, arg, exec, spawn_wait } = init;
  if (!init.user) {
    exec_modules.clear();
    received = null;
  }
  if (init.machine)
    machine = init.machine;
  assert(machine, "a thread without the kernel");
  clearTimeout(spare_timeout);
  let kernel = prewarmed;
  prewarmed = null;
  report_collections = false;
  const memory = kernel?.memory ?? machine.memory;
  memory.grow(0);
  const context = take_user_context(init, user_context);
  if (!init.user || init.copy)
    spare = null;
  if (!kernel) {
    try {
      kernel = create_kernel(machine.vmlinux, memory);
    } catch (error) {
      if (spawn_wait === null)
        throw error;
      report_spawn(memory, spawn_wait, -12);
      quit();
      return;
    }
  }
  const { instance } = kernel;
  const user = user_imports({
    kernel_memory: memory,
    get_kernel_instance: () => instance,
    copies: kernel.copies,
    context: context ?? null,
    copied: init.copy
  });
  kernel.bind(user);
  try {
    if (context === void 0)
      throw new RangeError("user memory allocation failed");
    user.prepare();
  } catch (error) {
    if (spawn_wait === null)
      throw error;
    report_spawn(memory, spawn_wait, -12, instance);
    quit();
    return;
  }
  if (spawn_wait !== null)
    report_spawn(memory, spawn_wait, 1, instance);
  if (exec) {
    const next_wait_ms = worker_waits();
    let handoff;
    while ((handoff = Atomics.load(exec.control, EXEC_HANDOFF)) === HANDOFF_WAIT) {
      const wait_ms = next_wait_ms(1);
      Atomics.wait(exec.control, EXEC_HANDOFF, HANDOFF_WAIT, wait_ms < 0 ? Infinity : wait_ms);
    }
    if (handoff !== HANDOFF_RUN) {
      quit();
      return;
    }
  }
  try {
    instance.exports.__indirect_function_table.get(fn >>> 0)(arg);
  } catch (error) {
    if (error !== HALT_KERNEL)
      throw error;
    if (thread_ended) {
      keep_spare(user.context);
      if (spare && Number.isFinite(platform.spare_memory_idle_ms)) {
        spare_timeout = setTimeout(drop_spare, platform.spare_memory_idle_ms);
      }
      offer(kernel);
    }
  }
}
function worker_imports(memory, current, user) {
  return {
    env: { memory },
    boot: {
      get_devicetree: unavailable,
      get_initramfs: unavailable,
      get_initrd: unavailable
    },
    user,
    kernel: kernel_imports({
      is_worker: true,
      memory,
      spawn_worker(fn, arg, name, user_memory, context, spawn_wait) {
        let exec = null;
        if (user_memory === UserMemory.Exec) {
          const image = current().take_exec_image();
          if (!image)
            return -22;
          exec = { ...image, control: new Int32Array(new SharedArrayBuffer(4)) };
        }
        if (context && user_memory === UserMemory.Share)
          shared.add(context.memory);
        const direct = new MessageChannel();
        postMessage({
          type: "spawn_worker",
          name,
          port: direct.port1,
          exec_in_place: context !== null,
          ...exec?.cached != null ? { exec_cached: exec.cached } : {}
        }, [direct.port1]);
        direct.port2.postMessage({
          type: "init",
          fn,
          arg,
          user: context && {
            module: context.module,
            maximum_pages: context.maximum_pages,
            memory_id: memory_id(context.memory)
          },
          copy: user_memory === UserMemory.Copy,
          spawn_wait,
          exec
        });
        if (context) {
          direct.port2.postMessage({ memory: context.memory });
        }
        if (exec)
          current().set_successor(exec.control);
        return 0;
      },
      boot_console_write(message) {
        postMessage({ type: "boot_console_write", message });
      },
      boot_console_close() {
        postMessage({ type: "boot_console_close" });
      },
      terminate_machine(reason) {
        postMessage({ type: "terminate_machine", reason });
      },
      run_on_main(fn, arg) {
        postMessage({ type: "run_on_main", fn, arg });
      },
      get_user_context() {
        return current().context;
      },
      halt_worker() {
        thread_ended = true;
      },
      exec_cache_drop(handle) {
        postMessage({ type: "exec_cache_drop", handle });
      }
    }),
    virtio: {
      set_features: unavailable,
      setup: unavailable,
      reset: unavailable,
      enable_vring: unavailable,
      disable_vring: unavailable,
      notify: unavailable
    }
  };
}
listen_endpoint(endpoint, {
  message(raw) {
    const message = raw;
    if (message.type === "quit") {
      quit();
      return;
    }
    if (message.type === "drop_spare") {
      drop_spare();
      return;
    }
    if (message.type === "prewarm") {
      prewarm(message);
      return;
    }
    if (message.type === "forwarded_init") {
      const { port, exec_module } = message;
      if (message.machine)
        machine = message.machine;
      update_exec_modules(message.exec_handles, message.exec_modules);
      let init = null;
      const begin = (user) => {
        stop_listening();
        port.close();
        start(init, user);
      };
      const stop_listening = listen_endpoint(port, {
        message(data) {
          if (init) {
            const { memory } = data;
            receive_memory(init.user.memory_id, memory);
            begin({ ...init.user, memory });
            return;
          }
          init = data;
          if (init.exec && exec_module)
            init.exec.module = exec_module;
          const { user } = init;
          if (!user)
            return begin(null);
          if (received?.id !== user.memory_id)
            return;
          begin({ ...user, memory: received.memory });
        }
      });
      port.start();
      return;
    }
    assert(message.user === null, "a user context from the page");
    start(message, null);
  }
});
if (!getBuiltinModule)
  post_endpoint(endpoint, { type: "started" });
