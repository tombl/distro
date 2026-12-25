import { readFileSync, writeFileSync } from "node:fs";
const parts = []; let ino = 1;
const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
function add(name, mode, data = Buffer.alloc(0), rmaj = 0, rmin = 0) {
  const n = Buffer.from(name + "\0");
  const h = "070701" + [ino++, mode, 0, 0, 1, 0, data.length, 0, 0, rmaj, rmin, n.length, 0].map((x) => x.toString(16).padStart(8, "0")).join("");
  parts.push(pad(Buffer.concat([Buffer.from(h), n])), pad(data));
}
add("dev", 0o40755); add("dev/console", 0o20600, undefined, 5, 1); add("init", 0o100755, readFileSync(process.argv[2])); add("TRAILER!!!", 0);
writeFileSync(process.argv[3], Buffer.concat(parts));
