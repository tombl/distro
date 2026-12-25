// usage: node stall.mjs <distro checkout> <spawn|connect> <cpus> <busy> <rounds>
// The checkout's packages/lowland must be built and hold the vmlinux.wasm to test.
// spawn:   seconds to start 20 programs from the last CPU while `busy` CPUs, from 0, compute.
// connect: longest wait in ms of guest calls that each need a new vsock connection,
//          while `busy` unpinned programs compute.
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
const [checkout, mode, cpus, busy, rounds] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(`${checkout}/packages/lowland/${path}`));
const { bootMachine, vsockDevice } = await load("dist/machine/index.js");
const { guestAgent } = await load("dist/guest/index.js");
const { blockDevice } = await load("dist/machine/index.js");
const root = await readFile(`${process.env.LOWLAND_TEST_ASSETS}/rootfs.erofs`);
const rootDevice = () =>
  blockDevice({
    capacity: root.byteLength,
    read(offset, target) {
      const source = root.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
const text = (bytes) => new TextDecoder().decode(bytes);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function boot() {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: Number(cpus), plugins: [rootDevice(), agent] });
  return { machine, agent };
}

const results = [];
for (let round = 0; round < Number(rounds); round++) {
  const { machine, agent } = await boot();
  try {
    if (mode === "spawn") {
      const spin = Array.from(
        { length: Number(busy) },
        (_, cpu) => `taskset -c ${cpu} awk 'BEGIN { while (i < 20000000) i++ }' &`,
      ).join("\n");
      const script = `
        read a _ </proc/uptime
        ${spin}
        sleep 1
        taskset -c ${Number(cpus) - 1} sh -c 'i=0; while [ $i -lt 20 ]; do /bin/busybox true; i=$((i+1)); done'
        read b _ </proc/uptime
        wait
        read c _ </proc/uptime
        echo "$a $b $c"`;
      const { stdout, stderr } = await agent.run(["sh", "-c", script]);
      const [a, b, c] = text(stdout).trim().split(" ").map(Number);
      if (!(c > a)) throw new Error(text(stderr));
      results.push(+(b - a - 1).toFixed(2));
      console.log(`round ${round}: 20 programs ${(b - a - 1).toFixed(2)} s, busy for ${(c - a).toFixed(2)} s`);
    } else {
      for (let i = 0; i < Number(busy); i++)
        await agent.exec(["sh", "-c", "sleep 1; exec awk 'BEGIN { while (i < 20000000) i++ }'"]);
      await sleep(1500);
      let worst = 0;
      const end = performance.now() + 5000;
      while (performance.now() < end) {
        const start = performance.now();
        await Promise.all(Array.from({ length: 4 }, () => agent.fs.stat("/tmp")));
        worst = Math.max(worst, performance.now() - start);
        await sleep(20);
      }
      results.push(Math.round(worst));
      console.log(`round ${round}: longest wait ${Math.round(worst)} ms`);
    }
  } finally {
    machine.close();
    await machine.closed.catch(() => {});
  }
}
console.log("RESULT", mode, `cpus=${cpus} busy=${busy}`, results.sort((a, b) => a - b).join(" "));
process.exit(0);
