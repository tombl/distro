// Applies each edit of hook/ports.cjs to the surveyed packages on this machine and shows what changed.
import { readFileSync, readdirSync, existsSync } from "node:fs";
const src = readFileSync("/work/hook/ports.cjs", "utf8").replace(/registerHooks\(\{[\s\S]*/, "module.exports = EDITS;"); const m = { exports: {} }; new Function("module", "require", src)(m, (await import("node:module")).createRequire(import.meta.url));
for (const [name, files] of Object.entries(m.exports)) for (const [file, edit] of Object.entries(files)) { const d = `/work/survey/p/${name.replace("/", "+")}`; if (!existsSync(d)) { console.log(name, "not here"); continue; }
  const dir = file.replace(/[^/]*$/, ""), re = new RegExp(`^${file.slice(dir.length).replaceAll(".", "\\.").replace("*", "[^/]*")}$`); const f = readdirSync(`${d}/${dir}`).find((x) => re.test(x)); if (!f) { console.log(name, file, "NO FILE"); continue; }
  const a = readFileSync(`${d}/${dir}${f}`, "utf8"), b = edit(a); let i = 0; while (i < b.length && a[i] === b[i]) i++; console.log(name, file, a === b ? "UNCHANGED" : JSON.stringify(b.slice(Math.max(0, i - 20), i + 130))); }
