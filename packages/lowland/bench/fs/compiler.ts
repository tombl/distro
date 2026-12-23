// SPDX-License-Identifier: MIT
//
// Times `make -j` of zlib through ccache, with the cache in a host directory
// that build machines share, or in the machine's own tmpfs.
//
//   node bench/fs/compiler.ts --store <directory> [options] [inputs...]
//
//   --store <path>     a build store to keep between runs
//   --dir <path>       where to keep scratch directories (default: a temporary one)
//   --machines <n>     machines building at once with one warm cache (1)
//   --rounds <n>       warm builds in each machine, after one cold one (6)
//   --tmpfs            keep the cache in the machine instead
//
// Inputs are local copies of the seed and the ccache and zlib archives, put in
// the store so that nothing is downloaded. Cold is a build into an empty
// cache; warm rebuilds with every result in it.

import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { build } from "../../src/build/index.ts";
import { diskScratch, diskStore } from "../../src/node/index.ts";
import { lib } from "../../src/pkgs/index.ts";
import pin from "../../src/pkgs/zlib/source.json" with { type: "json" };

const { values: options, positionals: inputs } = parseArgs({
  allowPositionals: true,
  options: {
    store: { type: "string" },
    dir: { type: "string", default: tmpdir() },
    machines: { type: "string", default: "1" },
    rounds: { type: "string", default: "6" },
    tmpfs: { type: "boolean", default: false },
  },
});
if (!options.store) throw new Error("--store <directory> is required");
const store = diskStore(options.store);
for (const path of inputs) await store.put(await openAsBlob(path));

const run = `${Date.now()}-${process.pid}`;
const program = (machine: string, rounds: number) =>
  lib.pkg(() => ({
    name: "bench",
    version: "0",
    cache: lib.ccache("bench"),
    src: lib.source(pin),
    // BusyBox has no clock finer than its scheduler tick. Building one also
    // loads the compiler, which is not part of what is timed.
    // The run is in the script so that no result is taken from the store.
    build: `
      : ${run}-${machine}
      cat >/tmp/now.c <<'END'
      #include <stdio.h>
      #include <time.h>
      int main(void) {
        struct timespec t;
        clock_gettime(CLOCK_MONOTONIC, &t);
        printf("%lld\\n", t.tv_sec * 1000000LL + t.tv_nsec / 1000);
      }
END
      CCACHE_DISABLE=1 cc -O3 /tmp/now.c -o /tmp/now
      ./configure --static >/dev/null
      ccache -z >/dev/null
      for round in $(seq ${rounds}); do
        make clean >/dev/null
        start=$(/tmp/now)
        make -j"$CORES" CC=cc libz.a >/dev/null
        echo "bench $round $(($(/tmp/now) - start))"
      done
      ccache -s | grep -E 'hit|miss'
      touch "$out/done"
    `,
  }))();

const directory = await mkdtemp(join(options.dir, "lowland-bench-"));
const scratch = options.tmpfs ? undefined : diskScratch(directory);

async function measure(machine: string, rounds: number) {
  let log = "";
  await build(program(machine, rounds), {
    store,
    scratch,
    offline: inputs.length > 0,
    onProgress(event) {
      if (event.type === "log") log += Buffer.from(event.chunk).toString();
    },
  });
  const times = Array.from(log.matchAll(/^bench \d+ (\d+)$/gm), (match) => Number(match[1]) / 1000);
  if (times.length !== rounds) throw new Error(`expected ${rounds} times:\n${log}`);
  return { times, stats: log.match(/^cache .*$/gm)?.join("; ") };
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1]!;
try {
  const { times, stats } = await measure("cold", Number(options.rounds) + 1);
  const report: Record<string, unknown> = { cold_ms: times[0], warm_ms: median(times.slice(1)) };
  console.error(stats);
  if (!options.tmpfs && Number(options.machines) > 1) {
    const before = performance.eventLoopUtilization();
    const all = await Promise.all(
      Array.from({ length: Number(options.machines) }, (_, i) =>
        measure(`shared-${i}`, Number(options.rounds)),
      ),
    );
    report.shared_warm_ms = median(all.flatMap(({ times }) => times));
    report.shared_host_busy = performance.eventLoopUtilization(before).utilization.toFixed(2);
    console.error(all[0]!.stats);
  }
  console.log(JSON.stringify(report));
} finally {
  await rm(directory, { recursive: true, force: true });
}
