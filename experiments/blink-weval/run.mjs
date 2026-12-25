// OUT=... HOST=... ALPINE=... WEVAL=... SHARE=... node run.mjs PROGRAM:VARIANT:REPEATS...
//
// Boots a guest and times x86-64 BusyBox applets in it. Variants are `blink`, `off` (our loop, never
// compiling), `on`, and `on,NAME=VALUE...` for jit.c's settings.
//   OUT     what build.sh made
//   HOST    our host library's dist directory, with a kernel that has tmap()
//   ALPINE  an x86-64 Alpine root
//   WEVAL   our weval's prefix
//   SHARE   a directory for the guest's /host. Compiled code stays there for later runs, so use a new
//           one for a cold start.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const { OUT = "out", HOST, ALPINE, WEVAL, SHARE } = process.env;
const { bootConsole, bootMachine, consoleDevice, entropyDevice, fileSystemDevice } = await import(`${HOST}/machine/index.js`);
const { NodeFS } = await import(`${HOST}/node/index.js`);

const busybox = "/bin/busybox";
const count = (most) => `{ for (i = 1; i <= NF; i++) n[$i]++ } END { for (w in n) if (n[w] > ${most}) c++; print length(n), c }`;
const programs = {
  sha256: [busybox, "sha256sum", "/data"],
  md5: [busybox, "md5sum", "/data"],
  gzip: [busybox, "gzip", "-k", "-f", "/host/text"],
  grep: [busybox, "grep", "-c", "-E", "(tea|sin)[a-z]* .*[0-9]7$", "/host/text"],
  sort: [busybox, "sort", "-o", "/host/sorted", "/host/text"],
  awk: [busybox, "awk", count(60), "/host/text"],
  loop: [busybox, "sh", "-c", "i=0; while [ $i -lt 60000 ]; do i=$((i+1)); done; echo $i"],
};

// Inputs that are the same every time.
let seed = 1;
const random = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
const words = Array.from({ length: 3000 }, () =>
  Array.from({ length: 2 + random(8) }, () => "etaoinshrdlucmfw"[random(16)]).join(""));
const text = Array.from({ length: 20000 }, () =>
  [...Array.from({ length: 3 + random(10) }, () => words[random(3000)]), random(100000)].join(" ") + "\n").join("");
mkdirSync(SHARE, { recursive: true });
writeFileSync(`${SHARE}/text`, text);
const plan = process.argv.slice(2).map((item) => {
  const [name, variant, repeats] = item.split(":");
  const [kind, ...env] = variant.split(",");
  const interpreter = kind === "blink" ? ["/blink"] : ["/blink-weval", `=BW=${kind === "on" ? 1 : 0}`];
  return [`${name}-${variant}`, repeats, ...interpreter, ...env.map((e) => `=${e}`), ...programs[name]].join("\t");
});
writeFileSync(`${SHARE}/run`, plan.join("\n") + "\n");

const parts = [];
const add = (name, bytes, mode = 0o100755) => {
  const fields = [parts.length, mode, 0, 0, 1, 0, bytes.length, 0, 0, 0, 0, name.length + 1, 0];
  const pad = (b) => Buffer.concat([b, Buffer.alloc(-b.length & 3)]);
  const header = "070701" + fields.map((f) => f.toString(16).padStart(8, "0")).join("");
  parts.push(Buffer.concat([pad(Buffer.from(`${header}${name}\0`)), pad(Buffer.from(bytes))]));
};
for (const directory of ["bin", "lib"]) add(directory, "", 0o040755);
for (const name of ["init", "blink", "blink-weval"]) add(name, readFileSync(`${OUT}/${name}`));
for (const name of ["bin/busybox", "lib/ld-musl-x86_64.so.1"]) add(name, readFileSync(`${ALPINE}/${name}`));
add("data", Buffer.alloc(10_000_000, text));
add("TRAILER!!!", "");

// The guest writes mem.KEY and req.KEY, and waits for done.KEY.
const weval = spawn(`${WEVAL}/bin/weval`, ["chunk", "-i", `${OUT}/linked.wasm`, "--serve"], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { RUST_LOG: "weval=error", RUST_MIN_STACK: String(256 << 20) }, // md5 overflows the default stack
});
const answers = createInterface({ input: weval.stdout })[Symbol.asyncIterator]();
const seen = new Set();
let busy = Promise.resolve();
async function compile(key) {
  weval.stdin.write(["mem", "chunk", "addrs"].map((what) => `${SHARE}/${what}.${key}`).join("\t") + "\n");
  const { value } = await answers.next();
  if (value !== "ok") console.log(`weval: ${value}`);
  writeFileSync(`${SHARE}/tmp`, "");
  renameSync(`${SHARE}/tmp`, `${SHARE}/done.${key}`);
}
watch(SHARE, (_, file) => {
  const key = /^req\.(\d+)$/.exec(file ?? "")?.[1];
  if (!key || seen.has(key) || !existsSync(`${SHARE}/${file}`)) return;
  seen.add(key);
  busy = busy.then(() => compile(key));
});

const output = () => new WritableStream({ write: (chunk) => void process.stdout.write(chunk) });
const machine = await bootMachine({
  cpus: 2,
  args: ["quiet"],
  initcpio: new Uint8Array(Buffer.concat(parts)),
  plugins: [
    bootConsole(output()),
    consoleDevice(new ReadableStream({ start: (c) => c.close() }), output()),
    entropyDevice(),
    fileSystemDevice(new NodeFS(SHARE), { tag: "host", cache: false }),
  ],
});
await machine.closed;
weval.kill();
process.exit();
