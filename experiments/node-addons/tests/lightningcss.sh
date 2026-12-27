cd /root; mkdir -p v33 v32 && cd v33 && npm init -y >/dev/null && npm i --no-audit --no-fund lightningcss@1.33.0 2>&1 | tail -1; cp package-lock.json l1; cat > t.mjs <<'X'
import { transform, bundleAsync, bundle } from "lightningcss"; import { writeFileSync } from "node:fs";
console.log(String(transform({ filename: "a.css", code: Buffer.from(".a { color: #ff0000; &:hover { margin: 0 0 0 0 } }"), minify: true, targets: { chrome: 95 << 16 } }).code));
try { transform({ filename: "a.css", code: Buffer.from(".a { color: ; } }}") }) } catch (e) { console.log("syntax error:", e.message, e.loc) }
writeFileSync("a.css", '@import "b.css"; .a{color:red}'); writeFileSync("b.css", ".b{color:blue}");
console.log("bundle", String(bundle({ filename: "a.css", minify: true }).code)); console.log("bundleAsync", String((await bundleAsync({ filename: "a.css", minify: true, resolver: { resolve: async (s) => s, read: async (f) => (await import("node:fs/promises")).readFile(f, "utf8") } })).code));
console.log("visitor", String(transform({ filename: "a.css", minify: true, code: Buffer.from(".a{width:16px}"), visitor: { Length: (l) => ({ unit: "rem", value: l.value / 16 }) } }).code));
X
echo "== 1.33.0"; node t.mjs; echo "exit $?"
cd ../v32 && npm init -y >/dev/null && npm i --no-audit --no-fund lightningcss@1.32.0 2>&1 | tail -1; echo "== 1.32.0"; cp ../v33/t.mjs .; node t.mjs 2>&1 | grep -v "^ *at " | cut -c1-200; 
echo "== both in one process"; node -e 'try{require("/root/v33/node_modules/lightningcss");console.log("1.33 ok")}catch(e){console.log(e.message)} try{require("/root/v32/node_modules/lightningcss");console.log("1.32 SILENT")}catch(e){console.log("1.32:",e.message.split("\n")[0])}' 
