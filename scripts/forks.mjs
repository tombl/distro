// usage: node forks.mjs <rounds> <name>=<distro checkout>:<kernel.wasm> ...
// Time per command of a shell that runs 200, arms interleaved, a fresh boot per round.
import { copyFile, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const [rounds, ...arms] = process.argv.slice(2);
if (rounds === "one") {
  const [checkout, cpus] = arms;
  const load = (path) => import(pathToFileURL(`${checkout}/packages/lowland/${path}`));
  const { bootMachine, blockDevice } = await load("dist/machine/index.js");
  const { guestAgent } = await load("dist/guest/index.js");
  const root = await readFile(`${process.env.LOWLAND_TEST_ASSETS}/rootfs.erofs`);
  const disk = blockDevice({
    capacity: root.byteLength,
    read(offset, target) {
      const source = root.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: Number(cpus), plugins: [disk, agent] });
  const loop = (n) => `i=0; while [ $i -lt ${n} ]; do /bin/busybox true || exit 1; i=$((i+1)); done`;
  await agent.run(["sh", "-c", loop(10)]);
  const start = performance.now();
  const { status } = await agent.run(["sh", "-c", loop(200)]);
  if (!status.success) throw new Error(JSON.stringify(status));
  console.log(`MS ${((performance.now() - start) / 200).toFixed(2)}`);
  machine.close();
  process.exit(0);
}
const results = {};
for (let round = 0; round < Number(rounds); round++) {
  for (const arm of arms) {
    const [name, rest] = arm.split("=");
    const [checkout, kernel] = rest.split(":");
    await copyFile(kernel, `${checkout}/packages/lowland/vmlinux.wasm`);
    const { stdout, stderr } = spawnSync(process.execPath, [process.argv[1], "one", checkout, "1"], { encoding: "utf8", timeout: 120000 });
    const ms = /MS (\S+)/.exec(stdout)?.[1];
    if (!ms) console.log(name, "FAILED", stdout.slice(-500), stderr.slice(-1500));
    else (results[name] ??= []).push(Number(ms));
  }
}
for (const [name, ms] of Object.entries(results)) {
  ms.sort((a, b) => a - b);
  console.log(`RESULT ${name} median ${ms[Math.floor(ms.length / 2)]} ms, all ${ms.join(" ")}`);
}
