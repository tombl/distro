// Fetches what the recipe builds need: Clang and BusyBox from a CI run, and main's kernel and agent.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, openAsBlob, readdirSync, writeFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { readImage, writeImage } from "../packages/lowland/src/erofs.ts";
import { diskStore } from "../packages/lowland/src/node/store.ts";
import { CACHE } from "../scripts/packages.ts";
import pins from "../packages/lowland/src/pkgs/lib/seed.json" with { type: "json" };

/** The files of a Nix archive, by path. */
function unpack(nar) {
  const files = {};
  let at = 0;
  const bytes = () => {
    const size = Number(nar.readBigUInt64LE(at));
    const value = nar.subarray(at + 8, at + 8 + size);
    at += 8 + Math.ceil(size / 8) * 8;
    return value;
  };
  const word = () => bytes().toString();
  const node = (path) => {
    word();
    for (let key = word(); key !== ")"; key = word()) {
      if (key === "type" || key === "target") word();
      else if (key === "executable") word();
      else if (key === "contents") files[path] = bytes();
      else if (key === "entry") {
        word(); word();
        const name = word();
        word();
        node(`${path}/${name}`);
        word();
      }
    }
  };
  word();
  node("");
  return files;
}
async function fetch_nix(hash) {
  const info = await (await fetch(`https://linuxwasm.cachix.org/${hash}.narinfo`)).text();
  const url = /^URL: (.*)$/m.exec(info)[1];
  const nar = await (await fetch(`https://linuxwasm.cachix.org/${url}`)).arrayBuffer();
  return unpack(zstdDecompressSync(Buffer.from(nar)));
}
const lowland = new URL("../packages/lowland/", import.meta.url);
copyFileSync("check/trap.txt", new URL("src/machine/trap.wat.ts", lowland));
writeFileSync(new URL("vmlinux.wasm", lowland), (await fetch_nix("xv1jg68kyz3gcrb3z4jkz5lzl3iwhzxx"))["/vmlinux.wasm"]);
writeFileSync(new URL("agent.img", lowland), (await fetch_nix("n6aqjyk9q94810kvf4mc21brykb8520v"))[""]);

mkdirSync("check/bootstrap", { recursive: true });
if (!readdirSync("check/bootstrap").length)
  execFileSync("gh", ["run", "download", "51573288400", "-R", "tombl/distro", "-n", "bootstrap", "-D", "check/bootstrap"], { stdio: "inherit" });
const root = await readImage(await openAsBlob("check/bootstrap/seed.erofs"));
const is_busybox = (name, node) =>
  name === "busybox" || (node.type === "symlink" && /(^|\/)busybox$/.test(node.target));
const pick = (directory, busybox) => {
  const entries = new Map();
  for (const [name, node] of directory.entries) {
    if (node.type === "directory") {
      const picked = pick(node, busybox);
      if (picked.entries.size) entries.set(name, picked);
    } else if (is_busybox(name, node) === busybox) entries.set(name, node);
  }
  return { ...directory, entries };
};
const store = diskStore(`${CACHE}/store`);
for (const name of ["clang", "busybox"]) {
  const made = await store.put(await old_image(pick(root, name === "busybox")));
  const wanted = Buffer.from(pins[name].integrity.slice(7), "base64").toString("hex");
  if (String(made).replace(/^sha256[-:]/, "") !== wanted) throw new Error(`${name} is ${made}, not ${wanted}`);
}
/** The images were made when files were dated 1970. */
async function old_image(tree) {
  const bytes = Buffer.from(await writeImage(tree).arrayBuffer());
  const count = Number(bytes.readBigUInt64LE(1024 + 16));
  const end = 1024 + 128;
  let found = 0;
  for (let at = end; found < count; at += 32)
    if (bytes.readBigUInt64LE(at + 32) === 315619200n && (bytes.readUInt16LE(at) & ~4) === 1) {
      bytes.writeBigUInt64LE(0n, at + 32);
      found++;
    }
  return new Blob([bytes]);
}
console.log("ready");
