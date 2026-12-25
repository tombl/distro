// SPDX-License-Identifier: MIT
import { advice, keep_verdict, place, type Verdict } from "./disk-advice.ts";
import type { Session } from "./storage.ts";

export const standalone =
  matchMedia("(display-mode: standalone)").matches || Reflect.get(navigator, "standalone") === true;

// Only some browsers let a page offer to install itself. Their event can
// arrive long before anyone opens the installer, and works once.
type InstallPrompt = Event & { prompt(): Promise<{ outcome: string }> };
let install_prompt: InstallPrompt | undefined;
addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  install_prompt = event as InstallPrompt;
});

// One line each: the verdict, a detail for the installer, words for a person.
function reply(verdict: Verdict, detail: string | number = "") {
  const where = place(navigator.userAgent, navigator.maxTouchPoints, standalone);
  return `${verdict}\n${detail}\n${advice(verdict, where, !!install_prompt)}\n`;
}

async function room(session: Session) {
  if (session.mode === "live") {
    const reasons = {
      unavailable: "blocked",
      busy: "busy",
      offline: "occupied",
      recovery: "offline",
    } as const;
    return reply(reasons[session.reason]);
  }
  if (session.mode === "installed") return reply("unknown");
  const mib = Number(await ask_disk(session.worker, { type: "room" }));
  return mib ? reply("fits", mib) : reply("full");
}

// Firefox asks the person, and never answers if they ignore the question.
async function keep() {
  let answer: boolean | undefined;
  try {
    const limit = new Promise<false>((resolve) => setTimeout(resolve, 30_000, false));
    answer =
      (await navigator.storage.persisted?.()) ||
      (await Promise.race([navigator.storage.persist?.(), limit]));
  } catch {}
  return reply(keep_verdict(answer), install_prompt ? "prompt" : "");
}

async function add_app() {
  const prompt = install_prompt;
  install_prompt = undefined;
  try {
    // A refusal still gets the usual answer, now without the offer.
    await prompt?.prompt();
  } catch {}
  return keep();
}

export async function check_disk(session: Session, path: string) {
  if (path === "/room") return room(session);
  if (path === "/keep") return keep();
  if (path === "/app") return add_app();
}

export async function ask_disk(worker: Worker, message: object) {
  const { port1, port2 } = new MessageChannel();
  try {
    const answer = new Promise<string>((resolve) => {
      port1.onmessage = (event) => resolve(event.data);
    });
    worker.postMessage(message, [port2]);
    return await answer;
  } finally {
    port1.close();
  }
}
