// SPDX-License-Identifier: MIT
import {
  blockDevice,
  type BlockStorage,
  consoleDevice,
  entropyDevice,
  fileSystemDevice,
  networkDevice,
} from "lowland/devices";
import { bootMachine, type Device } from "lowland/machine";
import { guestAgent, MountFlags, type Guest } from "lowland/guest";
import {
  dhcpServer,
  dnsServer,
  ethernetNetwork,
  fetchToHttp,
  httpToFetch,
  ipv4Host,
} from "lowland/network";
import { BrowserFS } from "lowland/browser";
import { serveGuest } from "@lowland/bridge-site/client";
import { standalone } from "./disk-check.ts";
import { guestFetch, openSession } from "./storage.ts";
import { displayHost } from "../display/host.ts";
import { serve, type LowlandView } from "../display/display.ts";
import { connectView } from "../windows/window.ts";
import { guestOrigins, siteHandler, type Pool } from "../display/origins.ts";
import { consoleOutput, handoff, log, stopped } from "./boot-log.ts";

async function open_live_disk(): Promise<BlockStorage> {
  const manifest_response = await fetch("/rootfs.erofs.json");
  if (!manifest_response.ok) {
    throw new Error(`failed to fetch rootfs manifest: ${manifest_response.status}`);
  }
  const { sha, size } = await manifest_response.json();
  const url = `/rootfs-${sha}.erofs`;
  log(`Live image · ${(size / 1048576).toFixed(1)} MiB`);
  const chunk_size = 256 * 1024;
  const chunks = new Map<number, Promise<Uint8Array>>();
  let whole: Uint8Array | undefined;

  const load_chunk = (index: number): Promise<Uint8Array> => {
    if (!chunks.has(index)) {
      chunks.set(
        index,
        (async () => {
          const start = index * chunk_size;
          const end = Math.min(start + chunk_size, size);
          const response = await fetch(url, {
            headers: { Range: `bytes=${start}-${end - 1}` },
          });
          if (response.status === 200) {
            whole = new Uint8Array(await response.arrayBuffer());
            if (whole.byteLength !== size) throw new Error("rootfs has the wrong size");
            return whole.subarray(start, end);
          }
          if (response.status !== 206) {
            throw new Error(`failed to fetch rootfs range: ${response.status}`);
          }
          const data = new Uint8Array(await response.arrayBuffer());
          if (data.byteLength !== end - start) throw new Error("short rootfs range response");
          return data;
        })(),
      );
    }
    return chunks.get(index)!;
  };

  return {
    capacity: size,
    async read(offset: number, target: Uint8Array) {
      const length = target.byteLength;
      if (offset < 0 || length < 0 || offset + length > size) {
        throw new RangeError("rootfs read is outside the disk");
      }
      if (whole) {
        target.set(whole.subarray(offset, offset + length));
        return length;
      }
      const first = Math.floor(offset / chunk_size);
      const last = Math.floor((offset + length - 1) / chunk_size);
      const loaded = await Promise.all(
        Array.from({ length: last - first + 1 }, (_, index) => load_chunk(first + index)),
      );
      for (let index = 0; index < loaded.length; index++) {
        const chunk_index = first + index;
        const chunk_start = chunk_index * chunk_size;
        const from = Math.max(offset, chunk_start);
        const to = Math.min(offset + length, chunk_start + loaded[index]!.byteLength);
        target.set(loaded[index]!.subarray(from - chunk_start, to - chunk_start), from - offset);
      }
      return length;
    },
  };
}

async function mount_live_system(guest: Guest) {
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/disk/by-id/virtio-live", "/lower", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  for (const [path, mode] of [
    ["/system/run", "0755"],
    ["/system/tmp", "1777"],
  ] as const) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount("tmpfs", path, { type: "tmpfs", data: `mode=${mode}` });
  }
}

// Production has a wildcard domain. A development server can supply a
// small set of relay origins instead, without baking them into /boot.
async function origins(): Promise<Pool | undefined> {
  if (location.origin === "https://low.land") return;
  const response = await fetch("/origins.json");
  if (!response.ok) throw new Error("This host has no guest relay origins.");
  return response.json();
}

async function start() {
  log("Lowland Linux");
  if (!crossOriginIsolated) throw new Error("Cross-origin isolation is unavailable.");
  const params = new URLSearchParams(location.search);
  log("Opening browser storage");
  const [session, pool] = await Promise.all([openSession(params.get("live") === "1"), origins()]);
  if (session.mode === "live") {
    log(
      {
        offline: "Existing disk kept offline.",
        recovery: "Local disk offline.",
        unavailable: "Local storage unavailable.",
        busy: "Local disk in use in another tab.",
      }[session.reason],
    );
  }
  const installed = session.mode === "installed";
  const settings = installed ? session.settings : {};
  let live_disk: BlockStorage | undefined;
  if (session.mode !== "installed") {
    try {
      live_disk = await open_live_disk();
    } catch (error) {
      // Release the exclusive OPFS handle before reporting the failed boot.
      if (session.mode === "install") await session.disk.virtio.close();
      throw error;
    }
  }

  const lan = ethernetNetwork();
  const router = ipv4Host(lan, "192.0.2.1/24");
  const dhcp = dhcpServer(router, { dns: [router.address] });
  const dns = dnsServer(router, () => [{ type: "A", data: router.address }]);
  const http = router.listenTcp(
    80,
    httpToFetch((request) => guestFetch(session, request)),
  );
  const nic = networkDevice(lan, { dhcp: true });
  const agent = guestAgent();

  const args = ["loglevel=4", "printk.time=0"];
  if (session.mode === "live") args.push(`lowland.disk=${session.reason}`);

  // A reload cuts power. Start writeback between one-second journal commits.
  if (installed)
    args.push("sysctl.vm.dirty_expire_centisecs=50", "sysctl.vm.dirty_writeback_centisecs=50");
  args.push(...(settings.cmdline ?? []));
  const extra = params.get("cmdline");
  if (extra) args.push(extra);

  log(installed ? "Booting from local disk" : "Booting live system");
  const devices: Device[] = [agent, consoleDevice(null, consoleOutput()), entropyDevice(), nic];
  if (live_disk) devices.push(blockDevice(live_disk, { serial: "live" }));
  if (session.mode !== "live") {
    devices.push(session.disk, fileSystemDevice(new BrowserFS(session.boot), { tag: "boot" }));
  }

  const machine = await bootMachine({
    cpus: settings.cpus ?? Math.max(1, Math.min(navigator.hardwareConcurrency || 1, 4)),
    args,
    devices,
    bootConsole: consoleOutput(),
  });
  // Ctrl+W is delete-word in a shell. Closing the page cuts power, so ask
  // first for as long as Linux is running.
  const running = new AbortController();
  addEventListener("beforeunload", (event) => event.preventDefault(), { signal: running.signal });
  void machine.exited.then((exit) => {
    running.abort();
    http.close();
    dns.close();
    dhcp.close();
    router.close();
    lan.close();
    if (exit.reason === "reboot") location.reload();
    else stopped(exit.reason === "crash" ? exit.error : "Linux stopped");
  });
  try {
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/system");
    if (session.mode === "installed") {
      await guest.mount("/dev/disk/by-id/virtio-root", "/system", {
        type: "ext4",
        data: "commit=1",
      });
    } else {
      await mount_live_system(guest);
    }
    await guest.enterRoot("/system");
    if (session.mode !== "live") {
      await guest.fs.mkdir("/boot", { recursive: true });
      await guest.mount("boot", "/boot", { type: "virtiofs" });
    }

    log("Root mounted · " + (installed ? "ext4" : "EROFS with writable overlay"));
    const init = await guest.spawn(["/init"], { env: { HOME: "/root" } });
    void init.status
      .then(
        () => guest.shutdown(),
        () => machine.exited,
      )
      .catch(stopped);

    const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
    const handler = (port: number) =>
      siteHandler(fetchToHttp(({ signal }) => router.connect(address, { port, signal })));
    const bridges = guestOrigins(handler, pool);
    const hub = !pool && serveGuest({ hub: "https://hub.localhost.low.land", fetch: handler });
    let app: LowlandView | undefined;
    void machine.exited.then(() => {
      bridges.close();
      if (hub) hub.close();
      app?.close();
    });
    const startup = await bridges.acquire(8080);

    // The agent can start a process before /init has bound the HTTP socket.
    // A refused first navigation just looks like a blank iframe under COEP.
    log("Waiting for guest HTTP");
    const request = handler(8080);
    const deadline = performance.now() + 15_000;
    for (;;) {
      try {
        const response = await request(new Request("http://localhost:8080/window.js"));
        await response.arrayBuffer();
        if (response.ok) break;
        throw Error("Guest HTTP returned " + response.status);
      } catch (error) {
        if (performance.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    log("Starting /etc/session");
    const host = displayHost(agent.vsock, {
      acquire: bridges.acquire,
      onError(error) {
        // An application failing to acquire an origin must not cover a running session.
        if (!app) stopped(error);
        else console.warn(error);
      },
    });
    const display = await serve(host, (view) => {
      if (app) return view.close();
      app = view;
      startup.release();
      log("Opening " + view.url.split("?")[0]);
      view.frame.title = "Guest session";
      connectView(view, host, (message) => {
        if (message.type === "title") document.title = message.title.slice(0, 80) + " · Lowland";
      });
      view.frame.addEventListener(
        "load",
        () => {
          display.close();
          handoff();
        },
        { once: true },
      );
      document.querySelector("main")!.replaceChildren(view);
    });
    const child = await guest.spawn(["/etc/session"], {
      env: {
        LOWLAND_DISPLAY: display.address,
        HOME: "/root",
        // Someone who added the app to keep a disk continues where they left off.
        ...(standalone && session.mode === "install" && { WELCOME: "land.low.Installer" }),
      },
    });
    void child.status
      .then((status) => {
        if (!app) stopped(`Session exited with status ${status.code}`);
        else if (app.isConnected) stopped("Session ended");
      }, stopped)
      .finally(() => child[Symbol.asyncDispose]());
  } catch (error) {
    await machine[Symbol.asyncDispose]();
    throw error;
  }
}

start().catch(stopped);
