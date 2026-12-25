import { readFileSync } from "node:fs"; import { measure } from "./measure.js";
const lib = await import(`file://${process.argv[2]}/dist/machine/index.js`);
console.log(JSON.stringify(await measure(lib, readFileSync("/tmp/b/boot.cpio")))); process.exit(0);
