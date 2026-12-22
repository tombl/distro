import { guestAgent, MountFlags } from "lowland/guest";
import {
  blockDevice,
  bootMachine,
  consoleDevice,
  memoryStorage,
  networkDevice,
} from "lowland/machine";
import { dhcpServer, ethernetNetwork, fetchToHttp, ipv4Host } from "lowland/network";
import { serveGuest } from "@lowland/bridge-site/client";
import { hubOrigin } from "./hub.js";

Object.assign(window, { bridgeOrigin: hubOrigin });

const status = document.querySelector("#status");
const log = document.querySelector("#log");
if (!status || !log) throw new Error("missing VM status or log");
const decoder = new TextDecoder();
const boot_console = consoleDevice(
  new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
  new WritableStream<Uint8Array>({
    write(chunk) {
      log.textContent += decoder.decode(Uint8Array.from(chunk), { stream: true });
    },
  }),
);

async function bytes(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`failed to fetch ${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// Boot eagerly, then serve: navigating a port origin never starts anything —
// like localhost, it shows what is listening or a connection-refused page.
// Cold tabs opened during boot wait at "Waiting for a VM…" and complete once
// serveGuest comes up. busybox httpd serves on 8080; wait for it to bind so
// the demo's first request doesn't race the server's startup.
(async () => {
  // Inbound only: the router forwards nothing, so the guest's own
  // connections out are refused.
  const lan = ethernetNetwork();
  const router = ipv4Host(lan, "192.0.2.1/24");
  const dhcp = dhcpServer(router, { gateway: router.address });
  const nic = networkDevice(lan, { dhcp: true });
  const rootfs = await bytes("/rootfs.erofs");
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    devices: [blockDevice(memoryStorage(rootfs)), agent, boot_console, nic],
  });
  const guest = await agent.init(machine);
  // The image is the root, beneath a writable layer in memory.
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/system");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.enterRoot("/system");
  const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(30_000) });
  const guestFetch = (port: number) =>
    fetchToHttp(({ signal }) => router.connect(address, { port, signal }));
  await guest.fs.mkdir("/tmp/www", { recursive: true });
  await guest.fs.writeTextFile("/tmp/www/index.html", "<h1>hello from the guest</h1>\n");
  await guest.spawn(["httpd", "-f", "-p", "8080", "-h", "/tmp/www"]);
  const httpd = guestFetch(8080);
  for (;;) {
    try {
      await (await httpd(new Request("http://localhost/"))).arrayBuffer();
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  serveGuest({
    hub: hubOrigin,
    fetch: guestFetch,
  });
  status.textContent = `serving — open any <port>.bridge.localhost:${new URL(hubOrigin).port} (httpd is on 8080)`;
})().catch((error) => {
  status.textContent = String(error);
  throw error;
});
