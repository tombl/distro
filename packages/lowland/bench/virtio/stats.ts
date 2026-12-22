import { cpus, loadavg } from "node:os";
import { readFileSync } from "node:fs";

export const median = (values: readonly number[]) => quantile(values, 0.5);

export function quantile(values: readonly number[], q: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
}

/** What the numbers were taken on, including who else was using it. */
export function environment() {
  let affinity = "unknown";
  try {
    affinity = /Cpus_allowed_list:\s*(\S+)/.exec(readFileSync("/proc/self/status", "utf8"))![1]!;
  } catch {
    // Not Linux.
  }
  return {
    node: process.version,
    v8: process.versions.v8,
    cpu: cpus()[0]?.model,
    affinity,
    load: loadavg().map((value) => Number(value.toFixed(2))),
  };
}

export function table(rows: readonly object[]) {
  if (rows.length === 0) return "";
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown) =>
    value === undefined
      ? ""
      : typeof value === "number" && !Number.isInteger(value)
        ? value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)
        : String(value);
  return [
    `| ${keys.join(" | ")} |`,
    `| ${keys.map(() => "---").join(" | ")} |`,
    ...rows.map(
      (row) => `| ${keys.map((key) => cell((row as Record<string, unknown>)[key])).join(" | ")} |`,
    ),
  ].join("\n");
}
