// SPDX-License-Identifier: MIT

import { workerDevice, type Device } from "lowland/machine";

const diskMiB = 256;

export type Session =
  | { mode: "live"; reason: "recovery" | "unavailable" | "busy" | "offline" }
  | { mode: "installed" | "install"; disk: Device; boot: FileSystemDirectoryHandle };

async function diskDevice(
  handle: FileSystemFileHandle,
  target?: FileSystemDirectoryHandle,
): Promise<Device> {
  const worker = new Worker(new URL("./opfs-disk-worker.ts", import.meta.url), {
    type: "module",
  });
  const devicePromise = workerDevice(worker);
  worker.postMessage(
    target
      ? { handle, serial: "install", target, capacity: diskMiB * 1024 * 1024 }
      : { handle, serial: "root" },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The disk did not respond.")), 8000);
  });
  try {
    const device = await Promise.race([devicePromise, deadline]);
    void device.closed.finally(() => worker.terminate()).catch(() => {});
    return device;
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
    const disk = await diskDevice(handle, installed ? undefined : boot);
    return {
      mode: installed ? "installed" : "install",
      disk,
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
