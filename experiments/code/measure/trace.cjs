// Counts --trace-opt --trace-deopt output by round: trace.cjs FILE
const { readFileSync } = require("node:fs");
const rounds = [{ round: 0, compiled: 0, bailed: 0, again: 0 }];
const seen = new Map();
const reasons = new Map();
for (const line of readFileSync(process.argv[2], "utf8").split("\n")) {
  const last = rounds.at(-1);
  if (line.startsWith("ROUND")) rounds.push({ round: rounds.length, compiled: 0, bailed: 0, again: 0 });
  else if (line.includes("completed optimizing")) {
    const name = /<JSFunction ([^ >]*)/.exec(line)?.[1] ?? "";
    last.compiled++;
    if (seen.has(name)) last.again++;
    seen.set(name, (seen.get(name) ?? 0) + 1);
  } else if (line.includes("bailout (kind")) {
    last.bailed++;
    const reason = /reason: ([^)]*)\)/.exec(line)?.[1] ?? "?";
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
}
console.log(JSON.stringify({ rounds, reasons: [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 6) }));
