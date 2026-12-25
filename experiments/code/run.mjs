// Boots the experiment's image on Node and runs one shell command in it:
//   node experiments/code/run.mjs [--cpus N] 'uname -a'
import { readFileSync } from "node:fs";
import {
  blockDevice,
  consoleDevice,
  entropyDevice,
  memoryStorage,
  networkDevice,
} from "../../packages/lowland/dist/devices/index.js";
import { guestAgent, MountFlags } from "../../packages/lowland/dist/guest/index.js";
import { bootMachine } from "../../packages/lowland/dist/machine/index.js";
import { dhcpServer, ethernetNetwork, ipv4Host } from "../../packages/lowland/dist/network/index.js";

const args = process.argv.slice(2);
const cpus = args[0] === "--cpus" ? Number(args.splice(0, 2)[1]) : 2;
const image = readFileSync(
  new URL("../windows/build/host/images/workspace.erofs", import.meta.url),
);
const log = [];
const output = () =>
  new WritableStream({ write: (bytes) => void log.push(new TextDecoder().decode(bytes)) });
const lan = ethernetNetwork();
const router = ipv4Host(lan, "192.0.2.1/24");
const dhcp = dhcpServer(router);
const agent = guestAgent();
const started = performance.now();
let machine;
try {
  machine = await bootMachine({
    cpus,
    devices: [
      blockDevice(memoryStorage(image), { serial: "root" }),
      agent,
      networkDevice(lan, { dhcp: true }),
      entropyDevice(),
      consoleDevice(null, output()),
    ],
    bootConsole: output(),
  });
  const guest = await agent.init(machine, { signal: AbortSignal.timeout(30_000) });
  for (const path of ["/lower", "/rw", "/system"]) await guest.fs.mkdir(path);
  await guest.mount("/dev/disk/by-id/virtio-root", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  for (const path of ["/rw/upper", "/rw/work"]) await guest.fs.mkdir(path);
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.enterRoot("/system");
  console.error(`booted in ${Math.round(performance.now() - started)} ms`);
  const result = await guest.run(["/bin/sh", "-c", args.join(" ")], {
    env: { HOME: "/root", PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" },
    cwd: "/root",
  });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  console.error("status", result.status);
} catch (error) {
  console.error(error);
  console.error(log.join("").split("\n").slice(-40).join("\n"));
  process.exitCode = 1;
}
process.exit();
