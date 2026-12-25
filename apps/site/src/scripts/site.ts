// SPDX-License-Identifier: MIT
import {
  blockDevice,
  type BlockStorage,
  consoleDevice,
  entropyDevice,
  fileSystemDevice,
} from "lowland/devices";
import { bootMachine, type Device } from "lowland/machine";
import { guestAgent, MountFlags, type Guest } from "lowland/guest";
import { createNetwork, guestFetchHandler, hostFetchNetwork } from "lowland/network";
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
  log(`Live image · ${(size / 1048576).toFixed(1)} MiB`);
  // Fetched whole, so that losing the network later can't break the system.
  const response = await fetch(`/rootfs-${sha}.erofs`);
  if (!response.ok) throw new Error(`failed to fetch rootfs: ${response.status}`);
  const image = new Uint8Array(await response.arrayBuffer());
  if (image.byteLength !== size) throw new Error("rootfs has the wrong size");
  return {
    capacity: size,
    read(offset, target) {
      const bytes = image.subarray(offset, offset + target.byteLength);
      target.set(bytes);
      return bytes.byteLength;
    },
  };
}

/** Starts a program that runs as long as the system, and logs what it writes until the handoff. */
async function start_service(guest: Guest, path: string, env: Record<string, string>) {
  const child = await guest.exec([path], { env });
  // A full pipe would stop it.
  for (const stream of [child.stdout, child.stderr]) stream.pipeTo(consoleOutput()).catch(() => {});
  return child;
}

async function mount_live_system(guest: Guest) {
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", {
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

// Two tabs can each run a machine, and a port names one origin for them all.
// Give each workspace its own, clear of those that people and Linux pick.
async function workspace_port() {
  for (let port = 61000; ; port++) {
    const free = await new Promise<boolean>((resolve) => {
      void navigator.locks.request("workspace:" + port, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        // Hold it until this page goes away.
        return lock && new Promise(() => {});
      });
    });
    if (free) return port;
  }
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

  const network = createNetwork(
    hostFetchNetwork({ fetch: (request) => guestFetch(session, request) }),
  );
  const agent = guestAgent();
  const nic = network.attach(agent);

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
  // The root is /dev/vda, and a disk to install to is /dev/vdb.
  if (live_disk) devices.push(blockDevice(live_disk));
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
    network.close();
    if (exit.reason === "reboot") location.reload();
    else stopped(exit.reason === "crash" ? exit.error : "Linux stopped");
  });
  try {
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/system");
    if (session.mode === "installed") {
      await guest.mount("/dev/vda", "/system", {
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
    const port = await workspace_port();
    const env = { HOME: "/root", LOWLAND_PORT: String(port) };
    const init = await start_service(guest, "/init", env);
    void init.status
      .then(
        () => guest.shutdown(),
        () => machine.exited,
      )
      .catch(stopped);

    const handler = (port: number) => siteHandler(guestFetchHandler(nic, { port }));
    const bridges = guestOrigins(handler, pool);
    const hub = !pool && serveGuest({ hub: "https://hub.localhost.low.land", fetch: handler });
    let app: LowlandView | undefined;
    void machine.exited.then(() => {
      bridges.close();
      if (hub) hub.close();
      app?.close();
    });
    const startup = await bridges.acquire(port);

    // The agent can start a process before /init has bound the HTTP socket.
    // A refused first navigation just looks like a blank iframe under COEP.
    log("Waiting for guest HTTP");
    const request = handler(port);
    const deadline = performance.now() + 15_000;
    for (;;) {
      try {
        const response = await request(new Request(`http://localhost:${port}/window.js`));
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
    const child = await start_service(guest, "/etc/session", {
      ...env,
      LOWLAND_DISPLAY: display.address,
      // Someone who added the app to keep a disk continues where they left off.
      ...(standalone && session.mode === "install" && { WELCOME: "land.low.Installer" }),
    });
    void child.status
      .then((status) => {
        if (!app) stopped(`Session exited with status ${status.code}`);
        else if (app.isConnected) stopped("Session ended");
      }, stopped)
      .finally(() => child.close());
  } catch (error) {
    await machine.close();
    throw error;
  }
}

start().catch(stopped);
