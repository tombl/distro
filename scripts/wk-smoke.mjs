import { createRequire } from "node:module";
const { webkit } = createRequire(import.meta.url)(process.argv[2]);
const b = await webkit.launch(); console.log("launched", b.version());
const p = await b.newPage(); console.log("page");
await p.goto("data:text/html,hi"); console.log("goto", await p.evaluate(() => navigator.userAgent));
await b.close(); process.exit(0);
