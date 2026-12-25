// usage: node probe.mjs <distro checkout> <cpus> <program>...   one machine per program
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
const [checkout, cpus, ...programs] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(`${checkout}/packages/lowland/${path}`));
const { bootMachine, blockDevice } = await load("dist/machine/index.js");
const { guestAgent } = await load("dist/guest/index.js");
const root = await readFile(`${process.env.LOWLAND_TEST_ASSETS}/rootfs.erofs`);
for (const program of programs) {
  const disk = blockDevice({ capacity: root.byteLength, read(o, t) { const s = root.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: Number(cpus), plugins: [disk, agent] });
  let end = "still running";
  machine.closed.then(() => (end = "closed"), (error) => (end = `DIED: ${error.message.slice(0, 200)}`));
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("timed out after 30 s")), 30000));
  try {
    await agent.fs.writeFile("/tmp/p", await readFile(program));
    await agent.run(["chmod", "755", "/tmp/p"]);
    // $EXTRA: files the program execs, put in /tmp.
    for (const file of (process.env.EXTRA ?? "").split(" ").filter(Boolean)) {
      await agent.fs.writeFile(`/tmp/${basename(file)}`, await readFile(file));
      await agent.run(["chmod", "755", `/tmp/${basename(file)}`]);
    }
    const { status, stdout, stderr } = await Promise.race([agent.run(["/tmp/p"]), timeout]);
    console.log(basename(program), JSON.stringify(status), new TextDecoder().decode(stdout).trim().slice(-300), new TextDecoder().decode(stderr).trim().slice(-300));
    await agent.run(["true"]);
  } catch (error) {
    console.log(basename(program), "ERROR", String(error).slice(0, 200));
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  console.log("  machine:", end);
  machine.close();
}
process.exit(0);
