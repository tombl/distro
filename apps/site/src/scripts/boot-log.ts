// SPDX-License-Identifier: MIT
// Kernel and agent writes can split a line at any byte. Give complete
// lines a single clock shared with the browser's pre-boot messages.
const screen = document.querySelector<HTMLElement>("#boot")!;
const output = screen.querySelector("pre")!;
let pending = false;
let finished = false;
output.textContent = "";

export function log(message: string, failed = false) {
  const stamp = document.createElement("span");
  stamp.className = "stamp";
  stamp.textContent = "[" + (performance.now() / 1000).toFixed(3).padStart(8) + "] ";
  const line = document.createElement("span");
  if (failed) line.className = "error";
  line.append(stamp, message, "\n");
  output.append(line);
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    screen.scrollTop = screen.scrollHeight;
    pending = false;
  });
}

export function consoleOutput() {
  const decoder = new TextDecoder();
  let partial = "";
  return new WritableStream<Uint8Array>({
    write(bytes) {
      if (finished) return;
      const lines = (partial + decoder.decode(bytes, { stream: true })).split("\n");
      partial = lines.pop()!;
      for (const line of lines) {
        const text = line.replace(/^\[\s*\d+\.\d+\]\s*/, "").trimEnd();
        if (text) log(text);
      }
    },
  });
}

export function handoff() {
  finished = true;
  screen.hidden = true;
}

export function stopped(reason: unknown) {
  finished = true;
  screen.hidden = false;
  screen.querySelector("p")!.hidden = false;
  log(String(reason), true);
}
