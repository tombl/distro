// SPDX-License-Identifier: MIT

import { workerDevice, type VirtioDevice } from "lowland/machine";
import { ask_disk, check_disk } from "./disk-check.ts";

type BootSettings = { cpus?: number; cmdline?: string[] };

// The installer labels the disk. A system that lost its files in /boot can
// still start from this page's own copies.
async function has_system(root: FileSystemDirectoryHandle) {
  try {
    const disk = await (await root.getFileHandle("root.ext4")).getFile();
    return (await disk.slice(1144, 1160).text()).replace(/\0+$/, "") === "LOWLAND_ROOT";
  } catch {
    // There is no disk, or another tab is using it.
    return false;
  }
}

async function installation(root: FileSystemDirectoryHandle, boot: FileSystemDirectoryHandle) {
  // apk may have written boot.json before the installer finished the disk.
  let file: FileSystemFileHandle | undefined;
  for await (const entry of boot.values()) {
    if (entry.name === ".installing") return { installed: false };
    if (entry.name === "boot.json" && entry instanceof FileSystemFileHandle) file = entry;
  }
  return { installed: !!file || (await has_system(root)), file };
}

async function read_settings(handle: FileSystemFileHandle): Promise<BootSettings> {
  const text = await (await handle.getFile()).text();
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON in /boot/boot.json.");
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("/boot/boot.json must contain an object.");
  }
  const { cpus, cmdline } = settings;
  if (cpus !== undefined && (!Number.isInteger(cpus) || cpus < 1 || cpus > 4)) {
    throw new Error("/boot/boot.json expects cpus between 1 and 4.");
  }
  if (
    cmdline !== undefined &&
    !(Array.isArray(cmdline) && cmdline.every((arg) => typeof arg === "string"))
  ) {
    throw new Error("/boot/boot.json expects cmdline to be an array of strings.");
  }
  return { cpus, cmdline };
}

export type Session =
  | { mode: "live"; reason: "recovery" | "unavailable" | "busy" | "offline" }
  | {
      mode: "installed" | "install";
      settings: BootSettings;
      disk: VirtioDevice;
      worker: Worker;
      boot: FileSystemDirectoryHandle;
    };

async function diskDevice(handle: FileSystemFileHandle, target?: FileSystemDirectoryHandle) {
  const worker = new Worker(new URL("./opfs-disk-worker.js", import.meta.url), {
    type: "module",
  });
  const devicePromise = workerDevice(worker);
  const modules = {
    devices: import.meta.resolve("lowland/devices"),
    machine: import.meta.resolve("lowland/machine"),
  };
  worker.postMessage(
    target ? { modules, handle, serial: "install", target } : { modules, handle, serial: "root" },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The disk did not respond.")), 8000);
  });
  try {
    const device = await Promise.race([devicePromise, deadline]);
    void device.virtio.closed.finally(() => worker.terminate()).catch(() => {});
    return { disk: device, worker };
  } catch (error) {
    worker.terminate();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function openSession(recovery: boolean): Promise<Session> {
  // A recovery boot never hands a guest the installed disk or its boot files.
  if (recovery) return { mode: "live", reason: "recovery" };
  let installed = false;
  const unavailable = { mode: "live", reason: "unavailable" } as const;
  if (!("serviceWorker" in navigator)) return unavailable;
  try {
    if (!navigator.serviceWorker.controller) {
      await navigator.serviceWorker.register("/service-worker.js");
    }
    const root = await navigator.storage.getDirectory();
    const boot = await root.getDirectoryHandle("boot", { create: true });
    const { file, ...found } = await installation(root, boot);
    installed = found.installed;
    const settings = file ? await read_settings(file) : {};
    const handle = await root.getFileHandle("root.ext4", { create: !installed });
    const { disk, worker } = await diskDevice(handle, installed ? undefined : boot);
    return {
      mode: installed ? "installed" : "install",
      settings,
      disk,
      worker,
      boot,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "NoModificationAllowedError") {
      return { mode: "live", reason: "busy" };
    }
    if (installed) throw error;
    if (error instanceof Error && error.name === "InvalidStateError") {
      return { mode: "live", reason: "offline" };
    }
    console.warn("Persistent installation is unavailable", error);
    return unavailable;
  }
}

// A guest-only endpoint. Each request has its own reply port, separate from
// the worker's virtio traffic. No installer requests leave the browser.
export async function guestFetch(session: Session, request: Request) {
  const url = new URL(request.url);
  if (url.origin !== "https://disk.lowland.invalid") return fetch(request);
  if (request.method === "POST") {
    if (url.pathname !== "/prepare") {
      const answer = await check_disk(session, url.pathname);
      if (answer) return new Response(answer);
    } else if (session.mode === "install") {
      const size = request.headers.get("X-Lowland-Size") ?? "default";
      return new Response(await ask_disk(session.worker, { type: "prepare", size }));
    }
  }
  return new Response(null, { status: 404 });
}
