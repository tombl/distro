// SPDX-License-Identifier: MIT

import { listen_endpoint, post_endpoint } from "./endpoint.ts";
import { prepare_code, prepare_image } from "./images.ts";
import { platform } from "./platform.ts";
import { assert } from "./util.ts";
import {
  create_halt_error,
  HALT_KERNEL,
  type Imports,
  type Instance,
  uncatchable,
  kernel_imports,
  type MachineTerminationReason,
  type UserContext,
  type UserWord,
  user_word_number,
} from "./wasm.ts";

export interface InitMessage {
  type: "init";
  fn: number;
  arg: number;
  vmlinux: WebAssembly.Module;
  memory: WebAssembly.Memory;
  user: UserContext | null;
}
export interface ForwardedInitMessage {
  type: "forwarded_init";
  port: MessagePort;
}
export type WorkerMessage =
  | {
      type: "spawn_worker";
      name: string;
      port: MessagePort;
    }
  | { type: "boot_console_write"; message: ArrayBuffer }
  | { type: "boot_console_close" }
  | { type: "terminate_machine"; reason: MachineTerminationReason }
  | { type: "run_on_main"; fn: number; arg: number }
  | { type: "worker_exit" };

/** Thrown by user.unwind() to abandon the user stack, caught by user.call(). */
const HALT_USER = create_halt_error("halt user");

const unavailable = () => {
  throw new Error("not available on worker thread");
};

const endpoint = platform.worker_endpoint();
const postMessage = (message: WorkerMessage, transfer?: Transferable[]) =>
  post_endpoint(endpoint, message, transfer);

function user_imports({
  kernel_memory,
  get_kernel_instance,
  context,
}: {
  kernel_memory: WebAssembly.Memory;
  get_kernel_instance: () => Instance;
  context: UserContext | null;
}): {
  context: UserContext | null;
  imports: Imports["user"];
} {
  // Values of enum wasm_handler_result in asm/wasm_imports.h.
  const WASM_HANDLER_ESCAPED = 1;

  let instance: WebAssembly.Instance | null = null;
  let pending_module_bytes: Uint8Array<ArrayBuffer> | null = null;
  let pending_context: UserContext | null = null;
  let pending_instance: WebAssembly.Instance | null = null;
  // One slot per nested SA_SIGINFO callback; null means its trampoline has
  // not requested the active signal payload yet.
  const siginfo_copy_results: (number | null)[] = [];
  // The exception a signal handler left through, such as a siglongjmp(). It
  // waits here while the kernel returns through the frames of the syscall
  // that delivered the signal, and user.rethrow resumes it beyond them.
  let escape: { error: unknown } | null = null;

  // Runs a handler, catching a wasm exception that would otherwise unwind the
  // kernel frames beneath it without running their epilogues. Only a thrown
  // WebAssembly.Exception, as siglongjmp() and C++ throw make, is an escape.
  // Traps, which may come from a nested syscall's kernel code, and the host's
  // own halts, which abandon those frames on purpose, pass through.
  function run_handler(handler: () => void): boolean {
    try {
      handler();
      return true;
    } catch (error) {
      if (!(error instanceof WebAssembly.Exception)) throw error;
      escape = { error };
      return false;
    }
  }

  function call_start(): void {
    assert(instance);
    const { _start, __lowland_init } = instance.exports;
    assert(typeof __lowland_init === "function");
    __lowland_init();
    assert(typeof _start === "function", "_start not found");
    _start();
    throw new Error("_start reached the end without exiting");
  }
  let call_entry = call_start;

  function instantiate(module: WebAssembly.Module, pgd: number): WebAssembly.Instance {
    const kernel_instance = get_kernel_instance();
    return new WebAssembly.Instance(module, {
      env: { memory: kernel_memory },
      linux: {
        pgd,
        tlb: kernel_instance.exports.user_tlb_v2(),
        fault: kernel_instance.exports.fault,
        poll: kernel_instance.exports.poll,
        syscall: kernel_instance.exports.syscall,
        get_thread_area: kernel_instance.exports.get_thread_area,
        copy_siginfo: (to: UserWord) => {
          const result = kernel_instance.exports.copy_siginfo(to);
          const current = siginfo_copy_results.length - 1;
          if (current >= 0) siginfo_copy_results[current] = result;
          return result;
        },
      },
    });
  }

  function bind(module: WebAssembly.Module, symbol: string, pgd: number) {
    const table = instance?.exports.__indirect_function_table;
    if (!(table instanceof WebAssembly.Table)) return -95; // EOPNOTSUPP
    const fn = instantiate(module, pgd).exports[symbol];
    if (typeof fn !== "function" || symbol === "__lowland_init") return -2; // ENOENT
    return table.grow(1, fn);
  }

  // For host work done on top of guest frames. Halts and guest exceptions
  // (C++ throws, longjmp out of a signal handler) keep going; anything else
  // becomes a trap, so the guest cannot catch it and run on.
  function guest_safe(error: unknown): unknown {
    if (error === HALT_USER || error === HALT_KERNEL) return error;
    if (error instanceof WebAssembly.Exception) return error;
    return uncatchable(error);
  }

  // Looks up a guest function pointer the kernel is about to call.
  function user_function(
    fn: UserWord,
    length: number,
    message = "Invalid function signature",
  ): Function {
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
    imports: {
      // program management:
      compile_begin(size) {
        pending_module_bytes = null;
        pending_context = null;
        pending_instance = null;
        try {
          pending_module_bytes = new Uint8Array(size >>> 0);
          return 0;
        } catch {
          return -12; // out of memory
        }
      },
      compile_write(buf, offset, size) {
        const source = buf >>> 0;
        const destination = offset >>> 0;
        const length = size >>> 0;
        const kernel_buffer = kernel_memory.buffer;
        if (
          !pending_module_bytes ||
          source > kernel_buffer.byteLength - length ||
          destination > pending_module_bytes.length - length
        ) {
          return -22; // invalid argument
        }
        pending_module_bytes.set(new Uint8Array(kernel_buffer, source, length), destination);
        return 0;
      },
      compile_end() {
        const bytes = pending_module_bytes;
        pending_module_bytes = null;
        if (!bytes) return -22; // invalid argument

        try {
          pending_context = prepare_image(bytes, context);
          return pending_context.image.pages;
        } catch {
          return -8; // exec format error
        }
      },
      publish(address, length) {
        if (!context || !pending_module_bytes) return -22;
        try {
          const symbol = new TextDecoder("utf-8", { fatal: true }).decode(
            new Uint8Array(kernel_memory.buffer, address >>> 0, length >>> 0),
          );
          const { image, recent } = prepare_code(pending_module_bytes, context);
          const slot = bind(image.module, symbol, get_kernel_instance().exports.user_pgd());
          if (slot >= 0) {
            context.recent = recent;
            context.bindings.push({ slot, module: image.module, symbol });
          }
          return slot;
        } catch (error) {
          return error instanceof RangeError ? -28 : -8; // ENOSPC or ENOEXEC
        }
      },
      compile_abort() {
        pending_module_bytes = null;
        pending_context = null;
        pending_instance = null;
      },
      prepare_mmu(pgd) {
        if (!pending_context) return -22;
        try {
          pending_instance = instantiate(pending_context.image.module, pgd);
          return 0;
        } catch {
          return -8;
        }
      },
      exec_instantiate() {
        assert(pending_context && pending_instance, "exec without a prepared image");
        context = pending_context;
        instance = pending_instance;
        pending_context = null;
        pending_instance = null;
        escape = null;
        call_entry = call_start;
      },
      unwind() {
        // The kernel's syscall export calls this once an exec in place has
        // replaced the instance whose frames are still beneath it.
        throw HALT_USER;
      },
      call() {
        try {
          call_entry();
        } catch (error) {
          if (error === HALT_USER) return 1;
          if (error === HALT_KERNEL) throw error;
          console.error("error running user module:", error);
        }
        return 0;
      },
      switch_entry(fn, arg) {
        // A private clone and a thread inherit the same compiled code.
        // Only now does the child have a CPU and its own current->mm.
        assert(context);
        const pgd = get_kernel_instance().exports.user_pgd();
        instance = instantiate(context.image.module, pgd);
        for (const { module, symbol, slot } of context.bindings) {
          assert(bind(module, symbol, pgd) === slot, "published table slot changed across clone");
        }

        call_entry = () => {
          user_function(fn, 1)(arg);

          // throw new Error("thread entrypoint reached the end without exiting");
          console.warn("thread entrypoint reached the end without exiting");
        };
      },

      rethrow() {
        // The kernel's syscall export calls this after the syscall that ran
        // an escaping handler has returned through the kernel.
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
            if (!run_handler(() => f(fn, sig))) return WASM_HANDLER_ESCAPED;
          } catch (error) {
            throw guest_safe(error);
          }
          return siginfo_copy_results.at(-1) ?? -22;
        } catch (error) {
          halted = error === HALT_KERNEL;
          throw error;
        } finally {
          // Non-local exits can unwind the kernel callback before its C cleanup.
          try {
            if (!halted) get_kernel_instance().exports.clear_siginfo();
          } finally {
            siginfo_copy_results.pop();
          }
        }
      },
    },
  };
}

function start(init: InitMessage) {
  const { fn, arg, vmlinux, memory } = init;
  // Refresh every WebAssembly.Memory received across a worker boundary
  // immediately, including any future additions to InitMessage. Chromium can
  // retain the fixed-length buffer wrapper captured before another isolate
  // grows it; grow(0) refreshes the wrapper before constructing any views.
  memory.grow(0);

  const user = user_imports({
    kernel_memory: memory,
    get_kernel_instance: () => instance,
    context: init.user,
  });
  init.user = null;
  const instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user)) as Instance;
  try {
    instance.exports.__indirect_function_table.get(fn >>> 0)!(arg);
  } catch (error) {
    if (error === HALT_KERNEL) return;
    throw error;
  }
}

function worker_imports({ vmlinux, memory }: InitMessage, user: ReturnType<typeof user_imports>) {
  return {
    env: { memory },
    boot: {
      get_devicetree: unavailable,
      get_initramfs: unavailable,
    },
    user: user.imports,
    kernel: kernel_imports({
      is_worker: true,
      memory,
      spawn_worker(fn, arg, name, context) {
        const direct = new MessageChannel();
        postMessage(
          {
            type: "spawn_worker",
            name,
            port: direct.port1,
          },
          [direct.port1],
        );
        direct.port2.postMessage({
          type: "init",
          fn,
          arg,
          vmlinux,
          memory,
          user: context,
        } satisfies InitMessage);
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
        return user.context;
      },
      worker_exit() {
        postMessage({ type: "worker_exit" });
      },
    }),
    virtio: {
      set_features: unavailable,
      setup: unavailable,
      reset: unavailable,
      enable_vring: unavailable,
      disable_vring: unavailable,
      notify: unavailable,
    },
  } satisfies Imports;
}

listen_endpoint(endpoint, {
  message(raw) {
    const message = raw as InitMessage | ForwardedInitMessage;

    // Initial workers receive InitMessage directly from the page. Workers
    // spawned by another worker receive their InitMessage over this port, which
    // works around a WebKit bug reclaiming shared Wasm memory across JS VMs.
    if (message.type === "forwarded_init") {
      const { port } = message;
      const stop_listening = listen_endpoint(port, {
        message(data) {
          stop_listening();
          port.close();
          start(data as InitMessage);
        },
      });
      port.start();
      return;
    }

    start(message);
  },
});
