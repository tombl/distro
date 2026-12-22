// SPDX-License-Identifier: MIT

import { workerDevice, type VirtioDevice } from "lowland/machine";

export type Session =
  | { mode: "live"; reason: "recovery" | "unavailable" | "busy" | "offline" }
  | {
      mode: "installed" | "install";
      disk: VirtioDevice;
      worker: Worker;
      boot: FileSystemDirectoryHandle;
    };

async function diskDevice(handle: FileSystemFileHandle, target?: FileSystemDirectoryHandle) {
  const worker = new Worker(new URL("./opfs-disk-worker.ts", import.meta.url), {
    type: "module",
  });
  const devicePromise = workerDevice(worker);
  worker.postMessage(target ? { handle, serial: "install", target } : { handle, serial: "root" });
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
  const installed = import.meta.env.PUBLIC_BOOT_MODE === "installed";
  const unavailable = { mode: "live", reason: "unavailable" } as const;
  if (!("serviceWorker" in navigator)) return unavailable;
  try {
    if (!installed || !navigator.serviceWorker.controller) {
      await navigator.serviceWorker.register("/service-worker.js", { scope: "/" });
    }
    const root = await navigator.storage.getDirectory();
    const boot = await root.getDirectoryHandle("boot", { create: !installed });
    const handle = await root.getFileHandle("root.ext4", { create: !installed });
    const { disk, worker } = await diskDevice(handle, installed ? undefined : boot);
    return {
      mode: installed ? "installed" : "install",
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
  if (request.url !== "https://disk.lowland.invalid/prepare") return fetch(request);
  if (session.mode !== "install" || request.method !== "POST") {
    return new Response(null, { status: 404 });
  }
  const size = request.headers.get("X-Lowland-Size") ?? "default";
  const { port1, port2 } = new MessageChannel();
  try {
    const reply = new Promise<string>((resolve) => {
      port1.onmessage = (event) => resolve(event.data);
    });
    session.worker.postMessage({ type: "prepare", size }, [port2]);
    return new Response(await reply);
  } finally {
    port1.close();
  }
}
