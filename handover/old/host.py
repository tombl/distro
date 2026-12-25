exec(open('/tmp/port.py').read().split("K='arch")[0])
P='packages/lowland/src/'
sub(P+'platform.ts',[
("""  /** Ends this worker. Messages posted after this may not arrive. */
  exit(): void;
""","""  /** Ends this worker. Messages posted after this may not arrive. */
  exit(): void;
  /**
   * In a worker, runs `then` once this worker holds `lock`, which it does until
   * it ends. Only a web page needs it, see `end_worker`.
   */
  hold(lock: string, then: () => void): void;
  /**
   * Terminates a worker that holds `lock`, whatever it runs, and resolves once
   * none of its code can run any more: at once in Node and Firefox, and after
   * 2 s in Chromium if the worker is busy. WebKit cannot stop a loop in Wasm,
   * so there this may never resolve.
   */
  end_worker(worker: WorkerEndpoint, lock: string): Promise<void>;
"""),
("""  exit() {
    self.close();
  },
""","""  exit() {
    self.close();
  },
  hold(lock, then) {
    // An error thrown in a microtask reaches the page, unlike a rejection.
    const run = () => queueMicrotask(then);
    navigator.locks
      .request(lock, () => {
        run();
        return new Promise(() => {});
      })
      // The page may not use locks. Then it never learns that a worker ended.
      .catch(run);
  },
  async end_worker(worker, lock) {
    void worker.terminate();
    // The only sign a page gets that a terminated worker has stopped.
    await navigator.locks.request(lock, () => {});
  },
"""),
("""    exit() {
      process.exit(0);
    },
""","""    exit() {
      process.exit(0);
    },
    hold(_lock, then) {
      then();
    },
    async end_worker(worker) {
      await worker.terminate();
    },
"""),
])
sub(P+'machine/wasm.ts',[
("    clear_siginfo(): void;\n",""),
("""    run_on_main(fn: number, arg: number): void;
  };""","""    run_on_main(fn: number, arg: number): void;
    /** The page's name for this worker, which no other worker of the machine gets. */
    worker_id(): number;
    /**
     * Ends a worker, whatever it runs. `wait` is a struct wasm_spawn_wait,
     * which completes once none of the worker's code can run any more.
     */
    end_worker(worker: number, wait: number): void;
  };"""),
("""  run_on_main,
  get_user_context,
  worker_exit,
}: {""","""  run_on_main,
  worker_id,
  end_worker,
  get_user_context,
  worker_exit,
}: {"""),
("""  run_on_main: (fn: number, arg: number) => void;
""","""  run_on_main: (fn: number, arg: number) => void;
  worker_id: () => number;
  end_worker: (worker: number, wait: number) => void;
"""),
("""    run_on_main,
  };
}""","""    run_on_main,
    worker_id,
    end_worker: (worker, wait) => end_worker(worker >>> 0, wait >>> 0),
  };
}"""),
])
sub(P+'machine/worker.ts',[
("""export interface ForwardedInitMessage {""","""/** What the page sends a worker first, and only it: the worker's name and work. */
export interface StartMessage {
  worker: number;
  /** For `platform.hold`. */
  lock: string;
  init: InitMessage | ForwardedInitMessage;
}
export interface ForwardedInitMessage {"""),
("""  | { type: "run_on_main"; fn: number; arg: number }
""","""  | { type: "run_on_main"; fn: number; arg: number }
  /** Ends another worker, for a kill, and completes a struct wasm_spawn_wait. */
  | { type: "end_worker"; worker: number; wait: number }
"""),
("""        siginfo_copy_results.push(null);
        let halted = false;
""","""        siginfo_copy_results.push(null);
"""),
("""        } catch (error) {
          // After exec_handoff(), the successor owns the task: this worker
          // must not run kernel code again.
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
""","""        } finally {
          siginfo_copy_results.pop();
        }
"""),
("function start(init: InitMessage) {\n","function start(worker: number, init: InitMessage) {\n"),
("worker_imports(init, user)) as Instance","worker_imports(worker, init, user)) as Instance"),
("function worker_imports({ vmlinux, memory }: InitMessage, user: ReturnType<typeof user_imports>) {\n","""function worker_imports(
  worker: number,
  { vmlinux, memory }: InitMessage,
  user: ReturnType<typeof user_imports>,
) {
"""),
("""        post({ type: "run_on_main", fn, arg });
      },
""","""        post({ type: "run_on_main", fn, arg });
      },
      worker_id: () => worker,
      end_worker(worker, wait) {
        post({ type: "end_worker", worker, wait });
      },
"""),
])
s=open(P+'machine/worker.ts').read()
i=s.index("platform.listen(parent, {")
s=s[:i]+'''platform.listen(parent, {
  message(raw) {
    const { worker, lock, init } = raw as StartMessage;
    platform.hold(lock, () => {
      // Initial workers receive InitMessage directly from the page. Workers
      // spawned by another worker receive their InitMessage over this port, which
      // works around a WebKit bug reclaiming shared Wasm memory across JS VMs.
      if (init.type === "forwarded_init") {
        const { port } = init;
        const stop_listening = platform.listen(port, {
          message(data) {
            stop_listening();
            port.close();
            start(worker, data as InitMessage);
          },
        });
        port.start();
        return;
      }

      start(worker, init);
    });
  },
});
'''
open(P+'machine/worker.ts','w').write(s)
sub(P+'machine/boot.ts',[
('import { platform } from "../platform.ts";','import { platform, type WorkerEndpoint } from "../platform.ts";'),
('import type { ForwardedInitMessage, InitMessage, WorkerMessage } from "./worker.ts";','import type {\n  ForwardedInitMessage,\n  InitMessage,\n  StartMessage,\n  WorkerMessage,\n} from "./worker.ts";'),
("""  /** How to end each running worker. */
  const workers = new Set<() => Promise<void>>();
""","""  /** Every running worker, by the name the kernel knows it by. */
  const workers = new Map<number, { worker: WorkerEndpoint; stop_listening: () => void }>();
  let next_worker = 0;
  const lock_prefix = `lowland-${crypto.randomUUID()}-`;
"""),
("Array.from(workers, (terminate) => terminate())","""
          Array.from(workers.values(), async ({ worker, stop_listening }) => {
            stop_listening();
            await worker.terminate();
          }),
        """),
("""      const worker = platform.spawn_worker(name);
""","""      const id = next_worker++;
      const worker = platform.spawn_worker(name);
"""),
("""              instance.exports.__indirect_function_table.get(message.fn >>> 0)!(message.arg);
              break;
""","""              instance.exports.__indirect_function_table.get(message.fn >>> 0)!(message.arg);
              break;
            case "end_worker":
              end_worker(message.worker, message.wait).catch(fail);
              break;
"""),
("workers.delete(terminate);","workers.delete(id);"),
("""      const terminate = async () => {
        stop_listening();
        await worker.terminate();
      };
      workers.add(terminate);
      worker.postMessage(init, init.type === "forwarded_init" ? [init.port] : undefined);
    };
""","""      workers.set(id, { worker, stop_listening });
      worker.postMessage(
        { worker: id, lock: lock_prefix + id, init } satisfies StartMessage,
        init.type === "forwarded_init" ? [init.port] : undefined,
      );
    };

    // A kill took the task of a worker that runs user code.
    const end_worker = async (id: number, wait: number) => {
      const doomed = workers.get(id);
      assert(doomed, "no such worker to end");
      // A web worker's messages are lost once it is terminated, so let those
      // it posted before that arrive first.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await platform.end_worker(doomed.worker, lock_prefix + id);
      if (finished) return;
      doomed.stop_listening();
      workers.delete(id);
      const words = new Int32Array(wasm_memory.buffer, wait, 2);
      // The kernel may free the wait once it has a status.
      const irq = words[1]!;
      Atomics.store(words, 0, 1);
      trigger_irq(irq);
    };
"""),
("""        run_on_main: unavailable,
        get_user""","""        run_on_main: unavailable,
        worker_id: unavailable,
        end_worker: unavailable,
        get_user"""),
])
