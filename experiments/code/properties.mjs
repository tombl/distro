// Until Node has ICU: writes out the code points of each \p{...} in the given
// files, because V8 without ICU rejects them as it parses the file.
//   node properties.mjs FILE...
import { readFileSync, writeFileSync } from "node:fs";

const cache = new Map();
function ranges(property, negated, escape) {
  const key = `${property} ${negated} ${escape}`;
  if (cache.has(key)) return cache.get(key);
  let result = null;
  try {
    const is = new RegExp(`^\\p{${property}}$`, "u");
    const hex = (point) => `${escape}u{${point.toString(16)}}`;
    result = "";
    let start = -1;
    for (let point = 0; point <= 0x110000; point++) {
      const inside = point < 0x110000 && is.test(String.fromCodePoint(point)) !== negated;
      if (inside && start < 0) start = point;
      if (!inside && start >= 0) {
        result += hex(start) + (point - 1 > start ? "-" + hex(point - 1) : "");
        start = -1;
      }
    }
  } catch {
    // A property of strings, or text that only looks like one.
  }
  cache.set(key, result);
  return result;
}

// Whether the text before a property leaves a character class open.
function in_class(before) {
  for (let i = before.length - 1; i >= 0 && before[i] !== "\n"; i--) {
    if (before[i] !== "[" && before[i] !== "]") continue;
    let slashes = 0;
    while (before[i - 1 - slashes] === "\\") slashes++;
    if (slashes === 0) return before[i] === "[";
  }
  return false;
}

for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, "utf8");
  let count = 0;
  const out = text.replace(/(?<!\\)(\\\\?)([pP])\{([\w=]+)\}/g, (all, escape, p, property, at) => {
    const points = ranges(property, p === "P", escape);
    if (points === null) return all;
    count++;
    // A string of nothing but properties is put into a class later.
    const list = /(["'`])(?:\\\\?p\{[\w=]+\}){2,}$/.exec(text.slice(Math.max(0, at - 200), at + all.length));
    const more = /^(?:\\\\?p\{[\w=]+\})+["'`]/.test(text.slice(at + all.length, at + 200));
    const first = /["'`]$/.test(text.slice(at - 1, at));
    const inside =
      in_class(text.slice(Math.max(0, at - 400), at)) || Boolean(list) || (first && more);
    if (process.env.SHOW)
      console.log(inside ? "in " : "out", JSON.stringify(text.slice(Math.max(0, at - 45), at + 25)));
    return inside ? points : `[${points}]`;
  });
  if (count && !process.env.SHOW) writeFileSync(file, out);
  if (count) console.log(count, file);
}
