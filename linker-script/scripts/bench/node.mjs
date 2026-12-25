import { readFileSync } from "node:fs"; import { run } from "./page.js";
const [dir, bootOnly] = process.argv.slice(2);
const r = await run(await import(`${dir}/dist/machine/index.js`), readFileSync("/tmp/bench/bench.cpio"), { bootOnly: !!bootOnly, cpus: Number(process.env.CPUS ?? 2) });
console.log(JSON.stringify(r)); process.exit(0);
