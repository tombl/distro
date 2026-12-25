// Checks TypeScript's own DOM and ES declarations: check.cjs TYPESCRIPT.JS ROUNDS
// Then waits, so that this process can still be looked at: until a line arrives
// on stdin, or for ten seconds.
const { PerformanceObserver } = require("node:perf_hooks");
const [path, rounds] = process.argv.slice(2);
const now = () => performance.now();
let at = now();
const lap = () => Math.round(-at + (at = now()));
const collections = [];
new PerformanceObserver((list) => collections.push(...list.getEntries())).observe({ entryTypes: ["gc"] });
const ts = require(path);
const out = { load: lap(), rounds: [] };
const ends = [now()];
for (let i = 0; i < Number(rounds); i++) {
  // Marks the rounds for --trace-opt, which writes to stdout as well.
  if (process.env.MARK) require("node:fs").writeSync(1, `ROUND ${i + 1}\n`);
  lap();
  const cpu = process.cpuUsage();
  const options = { strict: true, skipLibCheck: false, noEmit: true, types: [], lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] };
  const program = ts.createProgram([path.replace(/[^/]*$/, "lib.es5.d.ts")], options);
  const parse = lap();
  program.getTypeChecker();
  const bind = lap();
  const errors = program.getGlobalDiagnostics().length + program.getSemanticDiagnostics().length;
  out.rounds.push({ parse, bind, check: lap(), errors, cpu: Math.round(process.cpuUsage(cpu).user / 1000) });
  ends.push(now());
}
setTimeout(() => {
  out.rounds.forEach((round, i) => {
    const mine = collections.filter(({ startTime }) => startTime >= ends[i] && startTime < ends[i + 1]);
    round.gc = Math.round(mine.reduce((sum, { duration }) => sum + duration, 0));
    round.gcs = mine.length;
  });
  out.heap = Math.round(process.memoryUsage().heapUsed / 2 ** 20);
  console.log(JSON.stringify(out));
  setTimeout(() => process.exit(), 10_000);
  process.stdin.once("data", () => process.exit());
}, 100);
