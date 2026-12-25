// Runs the demo bundle in a browser, and commands in its Terminal.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import * as playwright from "playwright";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Serves DEMO, the bundle's lowland-vscode directory, and waits for a shell in it. */
export async function open(engine) {
  const demo = process.env.DEMO;
  if (!demo) throw new Error("DEMO=PATH/lowland-vscode is needed");
  const port = Number(process.env.PORT ?? 7100);
  const server = spawn(process.execPath, [`${demo}/serve.mjs`, String(port)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  process.on("exit", () => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.once("data", resolve);
    server.once("exit", () => reject(new Error("serve.mjs stopped")));
  });
  const executablePath = process.env[engine === "firefox" ? "FIREFOX" : "CHROME"];
  const browser = await playwright[engine].launch({
    ...(executablePath ? { executablePath } : {}),
    args: engine === "chromium" && process.env.JS_FLAGS ? ["--js-flags=" + process.env.JS_FLAGS] : [],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on("console", (message) => message.type() === "error" && errors.push(message.text().slice(0, 300)));
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));

  /** The first frame that is not in `not` and has text in `selector` that passes. */
  async function frame(selector, test = () => true, { not = [], limit = 60_000 } = {}) {
    const end = Date.now() + limit;
    for (;;) {
      for (const candidate of page.frames()) {
        if (not.includes(candidate)) continue;
        const text = await candidate
          .evaluate((selector) => document.querySelector(selector)?.innerText, selector)
          .catch(() => undefined);
        if (text !== undefined && test(text.replaceAll(" ", " "))) return candidate;
      }
      if (Date.now() > end) throw new Error("not shown: " + selector);
      await sleep(10);
    }
  }
  await page.goto(`http://localhost:${port}/`);
  const terminal = await frame(".xterm-rows", (text) => /project #/.test(text));
  const focus = () => terminal.locator(".xterm-screen").first().click();
  await focus();

  let count = 0;
  /** Runs a command, and returns what it printed as one line of text without spaces. */
  async function run(command, limit = 60_000) {
    const mark = `${++count}`;
    await focus(); // A new pane takes the focus.
    await page.keyboard.insertText(`clear; ${command}; echo "<""end${mark}>"`);
    await page.keyboard.press("Enter");
    const end = Date.now() + limit;
    for (;;) {
      const text = await terminal.evaluate(() => document.querySelector(".xterm-rows").innerText);
      const line = text.replace(/\s/g, "");
      if (line.includes(`<end${mark}>`)) return line.slice(0, line.indexOf(`<end${mark}>`));
      if (Date.now() > end) throw new Error(`no end of: ${command}\n${text}`);
      await sleep(20);
    }
  }
  /** Writes a file in the guest, by typing it. */
  async function put(path, text) {
    const data = gzipSync(text, { level: 9 }).toString("base64");
    await run(`: >${path}.b64`);
    for (let at = 0; at < data.length; at += 700) await run(`echo ${data.slice(at, at + 700)} >>${path}.b64`);
    await run(`base64 -d ${path}.b64 | gunzip >${path}`);
  }
  return { browser, page, terminal, errors, frame, focus, run, put };
}
export const tree = ".explorer-folders-view .monaco-list-row";

const field = (pid, name) =>
  Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);
/** This run's Chromium renderer with the most private memory. */
export function tab() {
  const parents = new Map();
  const renderers = [];
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
    try {
      parents.set(pid, readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1).split(" ")[1]);
      if (readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("type=renderer")) renderers.push(pid);
    } catch {}
  const mine = (pid) => pid === String(process.pid) || (parents.has(pid) && mine(parents.get(pid)));
  return renderers.filter(mine).sort((a, b) => field(b, "VmData") - field(a, "VmData"))[0];
}
