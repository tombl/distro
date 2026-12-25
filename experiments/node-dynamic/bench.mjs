// usage: node bench.mjs ROUNDS PROGRAM...   (programs in ~/nodebuild/share)
// With INTERPRET=1, runs only Octane, and without the JIT.
// Each round runs every program once in each benchmark, in turns, each in a guest
// of its own that is booted for it. Nothing else may run. Prints JSON lines.
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";

const [rounds, ...programs] = process.argv.slice(2);
const here = dirname(new URL(import.meta.url).pathname);
const guest = (script) =>
  execFileSync(`${here}/g.sh`, ["--cpus", "4", "--", "/bin/bash", "-c", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 1 << 26,
  });
// The first run reads and compiles the program; the kernel keeps it for the rest.
const timed = (command) =>
  `TIMEFORMAT=%R; { time ${command} >/dev/null; } 2>&1`;
const report = (round, program, name, value) =>
  console.log(JSON.stringify({ round, program, name, value: Number(value) }));

for (let round = 0; round < rounds; round++) {
  const order = round % 2 ? programs.toReversed() : programs;
  for (const p of process.env.INTERPRET ? [] : order) {
    const n = `/tmp/${p}`;
    // From memory, not from the host's disk through virtio-fs.
    const lines = guest(
      `cp ./${p} ${n}; ${timed(`${n} -e 0`)}; for i in 1 2 3 4 5; do ${timed(`${n} -e 0`)}; done;` +
        `${timed(`${n} hot.mjs`)}; ${timed(`${n} --no-turbofan hot.mjs`)}; ${timed(`${n} --allow-natives-syntax regexps.mjs`)}`,
    ).trim().split("\n");
    report(round, p, "first start, s", lines[0]);
    report(round, p, "later start, s", lines.slice(1, 6).map(Number).sort((a, b) => a - b)[2]);
    report(round, p, "hot.mjs, s", lines[6]);
    report(round, p, "hot.mjs without the JIT, s", lines[7]);
    report(round, p, "regexps.mjs, s", lines[8]);
  }
  for (const p of order) {
    for (const line of guest(`cp ./${p} /tmp/${p}; /tmp/${p} ${process.env.INTERPRET ? "--no-turbofan" : ""} octane.cjs octane`).trim().split("\n")) {
      const [, name, score] = /^(\S+) (\S+)/.exec(line);
      report(round, p, `Octane${process.env.INTERPRET ? " without the JIT" : ""}: ${name}`, score);
    }
  }
}
