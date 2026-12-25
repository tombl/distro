# Applies the display thread's host half of linux#165 to a tombl/distro checkout (cwd = packages/lowland/src)
def sub(f, *pairs):
    s = open(f).read()
    for a, b in pairs:
        assert s.count(a) == 1, (f, a, s.count(a)); s = s.replace(a, b)
    open(f, "w").write(s)
sub("machine/bus.ts",
 ("    const at = (dev: number) => connected[dev]!;\n", "    const at = (dev: number) => connected[dev]!;\n    const finish = (done: number) => {\n      if (!done) return;\n      const word = new Int32Array(memory.buffer, done >>> 0, 1);\n      Atomics.store(word, 0, 1);\n      Atomics.notify(word, 0);\n    };\n"),
 ("          .finally(() => {\n            if (!done) return;\n            const word = new Int32Array(memory.buffer, done >>> 0, 1);\n            Atomics.store(word, 0, 1);\n            Atomics.notify(word, 0);\n          });\n      },\n", "          .finally(() => finish(done));\n      },\n      config_written: (dev, done) => {\n        at(dev).config_written?.();\n        finish(done);\n      },\n"))
sub("machine/wasm.ts", ("    reset(dev: number, done: number): void;\n", "    reset(dev: number, done: number): void;\n    /** `done` is set to 1 once the device has seen the driver's config write. */\n    config_written(dev: number, done: number): void;\n"))
sub("machine/worker.ts", ("      reset: unavailable,\n", "      reset: unavailable,\n      config_written: unavailable,\n"))
sub("virtio/device.ts",
 ("  notify(vq: number): void;\n", "  notify(vq: number): void;\n  config_written?(): void;\n"),
 ("  /** The guest reset the device: drop guest-owned state, keep host state. */\n", "  protected config_written(): void {}\n\n  /** The guest reset the device: drop guest-owned state, keep host state. */\n"),
 ("        void drain(vq);\n      },\n      reset: () => {\n", "        void drain(vq);\n      },\n      config_written: () => {\n        if (!this.#attached || this.#stopped) return;\n        const { config } = this.#attached;\n        this.config.set(config.subarray(0, this.config.length));\n        this.config_written();\n        config.set(this.config);\n      },\n      reset: () => {\n"))
