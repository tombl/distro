// usage: node creds.mjs <distro checkout> <exec-creds program>
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
const [checkout, program] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(`${checkout}/packages/lowland/${path}`));
const { bootMachine, blockDevice } = await load("dist/machine/index.js");
const { guestAgent } = await load("dist/guest/index.js");
const root = await readFile(`${process.env.LOWLAND_TEST_ASSETS}/rootfs.erofs`);
const disk = blockDevice({ capacity: root.byteLength, read(o, t) { const s = root.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
const agent = guestAgent();
const machine = await bootMachine({ cpus: 2, plugins: [disk, agent] });
const bytes = await readFile(program);
const files = { image: ["/tmp/c", 0, 0o755], setuid: ["/tmp/c-suid", 0, 0o4755], setgid: ["/tmp/c-sgid", 1000, 0o2755] };
for (const [path, gid, mode] of Object.values(files)) {
  await agent.fs.writeFile(path, bytes);
  await agent.run(["chown", `0:${gid}`, path]);
  await agent.run(["chmod", mode.toString(8), path]);
}
let failed = 0;
async function check(name, args) {
  const { status, stderr } = await agent.run(["/tmp/c", ...args.map(String)]);
  if (!status.success) failed++;
  console.log(status.success ? "ok  " : "FAIL", name, status.success ? "" : JSON.stringify(status) + new TextDecoder().decode(stderr));
}
const cases = [
  ["as root", 0, "-", "/tmp/c", 0, 0, 0, 0],
  ["becomes user", 0, 1000, "/tmp/c", 1000, 1000, 1000, 1000],
  ["root, setuid image", 0, "-", "/tmp/c-suid", 0, 0, 0, 0],
  ["user, setuid image", 1000, "-", "/tmp/c-suid", 1000, 0, 1000, 1000],
  ["root, setgid image", 0, "-", "/tmp/c-sgid", 0, 0, 0, 1000],
];
for (const kind of ["vfork", "fork"]) for (const [name, ...rest] of cases) await check(`${kind} ${name}`, ["run", kind, ...rest]);
for (const steps of [[], ["user"], ["keepcaps"], ["keepcaps", "user", "one-cap"], ["keepcaps", "user", "no-caps"], ["noroot"], ["userns"], ["user", "userns"]])
  await check(`system() after ${steps.join(",") || "nothing"}`, ["system", ...steps]);
machine.close();
console.log("RESULT failed", failed);
process.exit(0);
