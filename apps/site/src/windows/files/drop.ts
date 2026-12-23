// SPDX-License-Identifier: MIT
import type { Session } from "../window.js";

type Result = { received: string; moved: number; copied: number; errors: string[] };
type DragSource = {
  rows: Element[];
  label: string;
  move(to: string, copy: boolean, progress: (file: string) => void): Promise<Result>;
};

export function draggable(row: HTMLElement, app: Session, start: () => DragSource | undefined) {
  // Keep suppressing the click through pointer release, even after Escape.
  const block = (event: MouseEvent) => event.stopImmediatePropagation();
  row.onpointerdown = (down) => {
    row.removeEventListener("click", block, true);
    if (down.button || down.pointerType === "touch") return;
    // WebKit can start a native selection drag on the second press.
    down.preventDefault();
    row.parentElement?.focus({ preventScroll: true });
    const id = down.pointerId;
    row.setPointerCapture(id);
    const controller = new AbortController();
    const signal = controller.signal;
    let active: DragSource | undefined;
    function send(phase: "over" | "drop" | "leave", event: PointerEvent, reply?: MessagePort) {
      if (!active) return;
      app.drag({
        phase,
        kind: event.ctrlKey || event.altKey ? "file-copy" : "file",
        label: active.label,
        x: event.clientX,
        y: event.clientY,
        reply,
      });
    }
    function stop() {
      controller.abort();
      if (!active) return;
      for (const item of active.rows) item.removeAttribute("data-dragging");
      if (row.hasPointerCapture(id)) row.releasePointerCapture(id);
      row.addEventListener("click", block, true);
    }
    function cancel() {
      if (active) send("leave", down);
      stop();
    }
    window.addEventListener(
      "pointermove",
      (event) => {
        if (event.pointerId !== id) return;
        if (!active) {
          if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 5) return;
          if (!row.isConnected || !(event.buttons & 1)) return stop();
          active = start();
          if (!active) return stop();
          for (const item of active.rows) item.setAttribute("data-dragging", "");
        }
        send("over", event);
      },
      { signal },
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && active) {
          event.stopPropagation();
          event.preventDefault();
          cancel();
        }
      },
      { signal, capture: true },
    );
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("pointercancel", cancel, { signal });
    row.addEventListener("lostpointercapture", cancel, { signal });
    window.addEventListener(
      "pointerup",
      (event) => {
        if (event.pointerId !== id) return;
        stop();
        if (!active) return;
        const { move } = active;
        const { port1, port2 } = new MessageChannel();
        const timer = setTimeout(() => port1.close(), 5000);
        port1.onmessage = async ({ data }) => {
          clearTimeout(timer);
          port1.onmessage = null;
          try {
            if (!row.isConnected) throw Error("Source changed");
            const progress = (file: string) => port1.postMessage({ file });
            port1.postMessage(await move(data.to, data.copy, progress));
          } catch (reason) {
            port1.postMessage({ error: reason instanceof Error ? reason.message : String(reason) });
          }
          port1.close();
        };
        send("drop", event, port2);
      },
      { signal },
    );
  };
}

export function move_entries(
  port: MessagePort,
  to: string,
  copy: boolean,
  progress: (name: string) => void,
) {
  return new Promise<Result>((resolve, reject) => {
    // Bound silence from a closed source, not the duration of a batch.
    function expired() {
      port.close();
      reject(Error("Source pane unavailable"));
    }
    let timer = setTimeout(expired, 30000);
    port.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.file) {
        timer = setTimeout(expired, 30000);
        return progress(data.file);
      }
      port.close();
      if (data.error) reject(Error(data.error));
      else resolve(data);
    };
    port.postMessage({ to, copy });
  });
}

// Read the browser's drag store synchronously, before the drop event returns.
type Input = File | FileSystemEntry;
export function inputs(data: DataTransfer): Input[] {
  const files: Input[] = [];
  for (const item of data.items) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    const file = entry?.isDirectory ? entry : (item.getAsFile() ?? entry);
    if (file) files.push(file);
  }
  return files.length ? files : Array.from(data.files);
}

export async function post(op: string, body: string | ArrayBuffer = "") {
  const response = await fetch("/drop/" + op, { method: "POST", body });
  const result = await response.text();
  if (!response.ok) throw Error(result);
  return result;
}

async function write(input: Input, path: string, progress: (name: string) => void) {
  const name = input.name;
  if (!name || name.includes("/") || name === "." || name === "..") throw Error("Invalid name");
  if (!(input instanceof File) && input.isDirectory) {
    await post("directory", path);
    const reader = (input as FileSystemDirectoryEntry).createReader();
    // A directory can arrive in multiple batches, including on Chromium.
    for (;;) {
      const children = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (!children.length) return;
      for (const child of children)
        await write(child, path + "/" + encodeURIComponent(child.name), progress);
    }
  }
  const file =
    input instanceof File
      ? input
      : await new Promise<File>((resolve, reject) =>
          (input as FileSystemFileEntry).file(resolve, reject),
        );
  await post("file", path);
  const chunk = 1024 * 1024;
  progress(name);
  for (let offset = 0; offset < file.size; offset += chunk) {
    if (file.size > chunk) progress(name + " · " + Math.floor((offset * 100) / file.size) + "%");
    // WebKit sends the whole file when a request's body is a slice of one on disk.
    await post("write", await file.slice(offset, offset + chunk).arrayBuffer());
  }
}

export async function import_entry(input: Input, to: string, progress: (name: string) => void) {
  await post("begin", to + "\n" + encodeURIComponent(input.name));
  try {
    await write(input, "item", progress);
    await post("finish");
  } catch (reason) {
    await post("cancel").catch(() => {});
    throw reason;
  }
}
