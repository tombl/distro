# what only the full binding can do: parseSync and watch mode
mkdir app; cd app; tar xzf /v/copied.tgz; cd node_modules/.pnpm/rolldown@1.6.0*/node_modules/rolldown || exit 1; cat > w.mjs <<X
import { parseSync } from "rolldown/utils"; import { watch } from "rolldown"; import { writeFileSync } from "node:fs";
console.log("parseSync", parseSync("a.js", "let a = 1").program.body[0].type); writeFileSync("i.js", "console.log(1)"); let n = 0;
const w = watch({ input: "i.js", output: { dir: "o" } }); w.on("event", async (e) => { console.log("watch", e.code, e.error ? String(e.error.stack).slice(0, 900) : ""); if (e.code === "BUNDLE_END") await e.result.close(); if (e.code === "END") { if (n++) { await w.close(); process.exit(0); } setTimeout(() => writeFileSync("i.js", "console.log(2)"), 300); } });
setTimeout(() => { console.log("watch: no second build in 20 s"); process.exit(1); }, 20000);
X
node w.mjs; echo "exit $?"
