// SPDX-License-Identifier: MIT
import { session } from "../window.js";

const summary = document.getElementById("summary")!;
const install_form = document.querySelector<HTMLFormElement>("#install")!;
const retry_form = document.querySelector<HTMLFormElement>("#retry")!;
const restart_form = document.querySelector<HTMLFormElement>("#restart")!;
const size_input = document.querySelector<HTMLInputElement>("#size")!;
const status_line = document.getElementById("status")!;
const progress = document.querySelector("progress")!;
const output = document.querySelector("details")!;
const output_text = output.querySelector("pre")!;
const app = await session();
app.title("Installer", "disk");
app.onFocus(() =>
  (document.querySelector<HTMLElement>("form:not([hidden]) :is(input, button)") ?? summary).focus(),
);

const summaries: Record<string, string> = {
  ready:
    "Keep files and packages in this browser between visits. Installation creates a fresh system. Files from this live session won’t be copied.",
  retry: "An earlier installation did not finish. Retry it at the size already allocated.",
  running: "Installing Lowland…",
  installed: "Your disk is ready. Restarting ends this session and discards its temporary files.",
  booted: "Lowland is already running from disk.",
  unavailable: "No installation disk is available. Open Lowland from the live image to install it.",
};
let timer: number | undefined;
let busy = false;

function report(text: string, failed = false) {
  status_line.textContent = text;
  status_line.classList.toggle("error", failed);
}

// apk reports “(3/12) Installing …”. The engine names the other steps.
function show_progress(lines: string[]) {
  let done = 0;
  let total = 0;
  for (const line of lines) {
    const step = /^\(\s*(\d+)\/(\d+)\)/.exec(line);
    if (step) [done, total] = [Number(step[1]), Number(step[2])];
  }
  if (total) {
    progress.max = total;
    progress.value = done;
  } else progress.removeAttribute("value");
}

async function refresh() {
  clearTimeout(timer);
  let text: string;
  try {
    const res = await fetch("/status");
    text = await res.text();
    if (!res.ok) throw Error(text);
  } catch (error) {
    report(`Cannot reach the installer: ${(error as Error).message}`, true);
    return;
  }
  const [state = "unavailable", job = "idle", ...rest] = text.split("\n");
  const lines = rest.filter((line) => line.trim());
  const last = lines.at(-1) ?? "";
  const failure = lines.find((line) => line.startsWith("ERROR:")) ?? last;
  const running = state === "running" || job === "running";
  summary.textContent = summaries[running ? "running" : state] ?? summaries.unavailable!;
  install_form.hidden = running || state !== "ready";
  document.querySelector<HTMLElement>(".hint")!.hidden = install_form.hidden;
  retry_form.hidden = running || state !== "retry";
  restart_form.hidden = running || state !== "installed";
  progress.hidden = !running;
  output.hidden = !lines.length;
  output_text.textContent = lines.join("\n");
  if (running) {
    show_progress(lines);
    report(last.startsWith("Installation complete") ? "Syncing files…" : last);
    timer = window.setTimeout(refresh, 1000);
  } else if (job !== "idle" && job !== "0") {
    // The engine prints its reason last, prefixed with its name.
    report(
      failure.replace(/^install-lowland: /, "") || `Installation failed (status ${job})`,
      true,
    );
  } else report("");
}

async function post(path: string, body = "") {
  if (busy) return;
  busy = true;
  try {
    const res = await fetch(path, { method: "POST", body });
    const text = await res.text();
    if (!res.ok) return report(text, true);
    else if (path === "/restart") report("Restarting…");
  } catch (error) {
    return report((error as Error).message, true);
  } finally {
    busy = false;
  }
  if (path !== "/restart") await refresh();
}

install_form.onsubmit = (event) => {
  event.preventDefault();
  const mib = size_input.valueAsNumber;
  if (!Number.isInteger(mib) || mib < 64) {
    report("Choose a whole number of MiB, at least 64.", true);
    size_input.focus();
    return;
  }
  report(`Starting a ${mib} MiB installation…`);
  void post("/install", String(mib));
};
retry_form.onsubmit = (event) => {
  event.preventDefault();
  void post("/install", "retry");
};
restart_form.onsubmit = (event) => {
  event.preventDefault();
  void post("/restart");
};

await refresh();
