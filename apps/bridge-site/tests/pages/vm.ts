import { guestAgent } from "lowland/guest";
import { bootMachine, consoleDevice, createNetwork, guestFetchHandler } from "lowland/machine";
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
  // Inbound only: the guest's own connections out are refused.
  const network = createNetwork();
  const rootfs = await bytes("/rootfs.erofs");
  // The root is an entry in the agent's mount table, beneath a writable
  // layer in memory.
  const guest = guestAgent({
    mounts: [{ path: "/", source: rootfs, type: "erofs", mode: "overlay" }],
  });
  const attachment = network.attach();
  await bootMachine({
    cpus: 1,
    plugins: [guest, boot_console, attachment],
  });
  await guest.fs.mkdir("/tmp/www");
  await guest.fs.writeTextFile("/tmp/www/index.html", "<h1>hello from the guest</h1>\n");
  await guest.spawn(["httpd", "-f", "-p", "8080", "-h", "/tmp/www"]);
  const httpd = guestFetchHandler(attachment, { port: 8080 });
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
    fetch: (port) => guestFetchHandler(attachment, { port }),
  });
  status.textContent = `serving — open any <port>.bridge.localhost:${new URL(hubOrigin).port} (httpd is on 8080)`;
})().catch((error) => {
  status.textContent = String(error);
  throw error;
});
