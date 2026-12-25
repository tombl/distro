// SPDX-License-Identifier: MIT
import { session } from "../window.js";

const summary = document.getElementById("summary")!;
const install_form = document.querySelector<HTMLFormElement>("#install")!;
const retry_form = document.querySelector<HTMLFormElement>("#retry")!;
const restart_form = document.querySelector<HTMLFormElement>("#restart")!;
const app_form = document.querySelector<HTMLFormElement>("#add-app")!;
const advice = document.getElementById("advice")!;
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
// Ask the page outside the guest about its storage. No answer, as in a host
// that has none to give, leaves the engine's own checks to decide.
async function ask(question: "room" | "keep" | "app") {
  const text = await fetch("/disk/" + question, { method: "POST" })
    .then((response) => (response.ok ? response.text() : ""))
    .catch(() => "");
  const [verdict = "", detail = "", message = ""] = text.split("\n");
  return { verdict, detail, message };
}
let room: ReturnType<typeof ask> | undefined;
let warned = false;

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
  let stop = "";
  if (!running && ["ready", "retry", "unavailable"].includes(state)) {
    const first = !room;
    const { verdict, detail, message } = await (room ??= ask("room"));
    if (first && verdict === "fits") size_input.value = detail;
    else if (verdict !== "fits") stop = message;
  }
  summary.textContent = stop || (summaries[running ? "running" : state] ?? summaries.unavailable!);
  if (stop || running) advice.hidden = app_form.hidden = true;
  install_form.hidden = running || !!stop || state !== "ready";
  document.querySelector<HTMLElement>(".hint")!.hidden = install_form.hidden;
  retry_form.hidden = running || !!stop || state !== "retry";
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

const install_button = install_form.querySelector("button")!;
const retry_button = retry_form.querySelector("button")!;
const app_button = app_form.querySelector("button")!;

// The browser may promise to keep the disk, ask the person first, or refuse.
// Asking follows a click, so that its question makes sense. A refusal is
// worth knowing before installing, but never prevents it.
async function secure(question: "keep" | "app") {
  if (busy) return "busy";
  busy = true;
  const buttons = [install_button, retry_button, app_button];
  for (const button of buttons) button.disabled = true;
  report("Asking your browser to keep the disk…");
  const { verdict, detail, message } = await ask(question);
  for (const button of buttons) button.disabled = false;
  busy = false;
  report("");
  warned = verdict === "refused";
  advice.textContent = message;
  advice.hidden = !warned;
  app_form.hidden = !warned || detail !== "prompt";
  install_button.textContent = warned ? "Install anyway" : "Install";
  retry_button.textContent = warned ? "Retry anyway" : "Retry installation";
  return verdict;
}
app_form.onsubmit = async (event) => {
  event.preventDefault();
  if ((await secure("app")) === "kept") report("Your browser will keep the disk.");
};

install_form.onsubmit = async (event) => {
  event.preventDefault();
  const mib = size_input.valueAsNumber;
  if (!Number.isInteger(mib) || mib < 64) {
    report("Choose a whole number of MiB, at least 64.", true);
    size_input.focus();
    return;
  }
  if (!warned && ["busy", "refused"].includes(await secure("keep"))) return;
  report(`Starting a ${mib} MiB installation…`);
  void post("/install", String(mib));
};
retry_form.onsubmit = async (event) => {
  event.preventDefault();
  if (!warned && ["busy", "refused"].includes(await secure("keep"))) return;
  void post("/install", "retry");
};
restart_form.onsubmit = (event) => {
  event.preventDefault();
  void post("/restart");
};

await refresh();
