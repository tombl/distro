// SPDX-License-Identifier: MIT
import {
  blockDevice,
  consoleDevice,
  entropyDevice,
  memoryStorage,
  networkDevice,
} from "lowland/devices";
import { guestAgent, MountFlags } from "lowland/guest";
import { bootMachine } from "lowland/machine";
import {
  dhcpServer,
  dnsServer,
  ethernetNetwork,
  fetchToHttp,
  httpToFetch,
  ipv4Host,
} from "lowland/network";
import { guestOrigins, siteHandler } from "./http.js";
import { displayHost } from "./display-host.js";
import { serve } from "./display/display.js";
import { connectView } from "./window.js";

const main = document.querySelector("main");
const name = new URL(location.href).searchParams.get("image") ?? "workspace";

// The bare display test uses the same machine without starting an init script.
export async function boot(image, output) {
  const lan = ethernetNetwork();
  const router = ipv4Host(lan, "192.0.2.1/24");
  const dhcp = dhcpServer(router, { dns: [router.address] });
  // As on low.land: the guest's plain HTTP goes out as the page's own HTTPS fetch.
  const dns = dnsServer(router, () => [{ type: "A", data: router.address }]);
  const http = router.listenTcp(
    80,
    httpToFetch((request) => fetch(request)),
  );
  const nic = networkDevice(lan, { dhcp: true });
  const agent = guestAgent();
  const devices = [
    blockDevice(memoryStorage(image), { serial: "root" }),
    agent,
    nic,
    entropyDevice(),
  ];
  if (output) devices.push(consoleDevice(null, output()));
  const machine = await bootMachine({ cpus: 4, devices, bootConsole: output?.() });
  machine.exited.then(() => {
    http.close();
    dns.close();
    dhcp.close();
    router.close();
    lan.close();
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/disk/by-id/virtio-root", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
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
  const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
  const handler = (port) =>
    siteHandler(fetchToHttp(({ signal }) => router.connect(address, { port, signal })));
  return { machine, guest, vsock: agent.vsock, handler };
}

export async function start(log, append, stopped) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("Invalid image name");
  if (!crossOriginIsolated) throw new Error("Cross-origin isolation is unavailable");
  log("Fetching " + name + ".erofs and relay addresses…");
  const [response, config] = await Promise.all([
    fetch("/images/" + name + ".erofs"),
    fetch("/origins.json"),
  ]);
  if (!response.ok) throw new Error("Unknown image");
  if (!config.ok) throw new Error("Relay configuration returned HTTP " + config.status);
  const [image, { origins, dynamic }] = await Promise.all([response.arrayBuffer(), config.json()]);
  let booting = true;
  function consoleOutput() {
    const decoder = new TextDecoder();
    return new WritableStream({
      write(bytes) {
        if (booting) append(decoder.decode(bytes, { stream: true }));
      },
    });
  }
  log("Loading the WebAssembly kernel and guest agent…");
  const { machine, guest, vsock, handler } = await boot(new Uint8Array(image), consoleOutput);
  const init = await guest.spawn(["/init"], { env: { HOME: "/root" } });
  void init.status
    .then(
      () => guest.shutdown(),
      () => machine.exited,
    )
    .catch(stopped);
  log("Linux ready");
  const { acquire, close } = guestOrigins(handler, { origins, dynamic });
  let app;

  machine.exited.then(() => {
    app?.close();
    close();
    stopped("Linux stopped");
  });
  // Only the two demo services have a known readiness probe.
  await Promise.all(
    Object.keys(origins).map(async (key) => {
      const number = Number(key);
      log(number + " · waiting for guest HTTP");
      const get = handler(number);
      const deadline = performance.now() + 10_000;
      for (;;) {
        try {
          const result = await get(new Request(origins[key] + "/window.js"));
          await result.arrayBuffer();
          if (result.ok) break;
        } catch (error) {
          if (performance.now() > deadline) throw error;
        }
        if (performance.now() > deadline) throw new Error("Guest service did not start");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      log(number + " · HTTP ready, connecting " + new URL(origins[key]).host);
      await acquire(number);
      log(number + " · service worker connected");
    }),
  );

  log("Starting /etc/session…");
  const host = displayHost(vsock, { acquire });
  const loaded = Promise.withResolvers();
  const display = await serve(host, (view) => {
    if (app) return view.close();
    app = view;
    log("Loading " + view.url + "…");
    view.frame.title = "Guest session";
    connectView(view, host, (message) => {
      if (message.type === "title" && typeof message.title === "string")
        document.title = message.title.slice(0, 80) + " · Lowland";
    });
    view.frame.addEventListener("load", () => loaded.resolve(), { once: true });
    main.replaceChildren(view);
  });
  try {
    const session = await guest.spawn(["/etc/session"], {
      env: { LOWLAND_DISPLAY: display.address },
      cwd: "/root",
    });
    void session.status
      .then(() => {
        loaded.reject(new Error("Session exited before presenting a document"));
        if (!booting) stopped("Session ended");
      }, loaded.reject)
      .finally(() => session.close());
    await loaded.promise;
    booting = false;
  } finally {
    display.close();
  }
}
