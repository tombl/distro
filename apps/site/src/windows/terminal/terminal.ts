// SPDX-License-Identifier: MIT

import { palette } from "../palette.js";

declare const Terminal: new (
  options: import("@xterm/xterm").ITerminalOptions,
) => import("@xterm/xterm").Terminal;
declare const FitAddon: typeof import("@xterm/addon-fit");

import { command, connectView, focusView, requestClose, session } from "../window.js";
import { serve, type LowlandView } from "../../display/display.js";
const app = await session(palette);
app.title("Terminal", "terminal");
const dark = matchMedia("(prefers-color-scheme: dark)");
const style = getComputedStyle(document.body);
const color = (key: string) => style.getPropertyValue("--" + key).trim();
function terminal_colors() {
  return {
    background: color("paper"),
    foreground: color("ink"),
    cursor: color("accent"),
    selectionBackground: color("selection"),
    ...(style.colorScheme === "dark" || (style.colorScheme === "light dark" && dark.matches)
      ? {}
      : {
          red: "#a33218",
          green: "#256245",
          yellow: "#916019",
          blue: "#254a97",
          cyan: "#006968",
          brightGreen: "#14794b",
          brightBlue: "#3251c6",
          brightCyan: "#13747b",
          brightYellow: "#946200",
        }),
  };
}
const term = new Terminal({
  fontSize: 15,
  lineHeight: 1.2,
  theme: terminal_colors(),
});
// A document that is not rendered yet can resolve empty custom properties,
// which xterm replaces with its own black and white. Retry once styles resolve.
let themed = "";
function apply_theme() {
  const theme = terminal_colors();
  if (!theme.background || !theme.foreground) return false;
  const key = JSON.stringify(theme);
  if (key !== themed) {
    themed = key;
    term.options.theme = theme;
  }
  return true;
}
function settle_theme(tries = 60) {
  if (!apply_theme() && tries) requestAnimationFrame(() => settle_theme(tries - 1));
}
dark.addEventListener("change", apply_theme);
addEventListener("pageshow", () => settle_theme());
document.addEventListener("visibilitychange", () => settle_theme());
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
// The prompt reports its working directory with OSC 7 before each command.
// Programs may name the window with OSC 0 or 2 until the next prompt.
const home = "/root";
let shell_title = "Terminal";
let program_title = "";
function show_title() {
  const title = program_title || shell_title;
  app.title(title, "terminal");
  document.title = title;
}
function directory_title(path: string) {
  if (path === home) return "Terminal";
  if (path === "/") return "/";
  return path.replace(/\/+$/, "").split("/").pop() || "Terminal";
}
term.parser.registerOscHandler(7, (text) => {
  const match = /^file:\/\/[^/]*(\/.*)$/.exec(text);
  if (!match) return false;
  let path = match[1]!;
  try {
    path = decodeURIComponent(path);
  } catch {}
  shell_title = directory_title(path);
  program_title = "";
  show_title();
  return true;
});
term.onTitleChange((title) => {
  program_title = title.trim().slice(0, 80);
  show_title();
});
const main = document.querySelector("main")!;
// Like CodeMirror, let the browser handle one Tab immediately after Escape.
// Escape itself still reaches the PTY, including in full-screen applications.
let release_tab = false;
term.attachCustomKeyEventHandler((event) => {
  if (event.type !== "keydown" || event.key === "Shift") return true;
  const release = release_tab && event.key === "Tab";
  release_tab = event.key === "Escape" && !event.isComposing;
  return !release;
});
addEventListener("blur", () => {
  release_tab = false;
});
const stack: LowlandView[] = [];
function show_top() {
  const top = stack.at(-1);
  main.inert = !!top;
  for (const view of stack) view.parentElement!.hidden = view !== top;
  if (top) focusView(top);
  else term.focus();
}
app.onFocus(() => {
  settle_theme();
  show_top();
});
command(main, { label: "Scroll to top", run: () => term.scrollToTop() });
command(main, { label: "Scroll to bottom", run: () => term.scrollToBottom() });
command(main, { label: "Select all terminal output", run: () => term.selectAll() });
command(main, { label: "Clear scrollback", run: () => term.clear() });
term.open(main);
settle_theme();
fit.fit();
term.focus();

// Only a standalone terminal needs to provide its own display.
const display =
  (await app.destination()) ??
  (
    await serve(app, (view) => {
      const page = document.createElement("section");
      page.className = "shell-view";
      const back = document.createElement("button");
      command(page, { label: "Return to shell", run: () => requestClose(view) });
      back.textContent = "Return to shell";
      back.onclick = () => requestClose(view);
      connectView(view, app, () => {});
      page.append(back, view);
      document.body.append(page);
      stack.push(view);
      show_top();
      view.closed.then(() => {
        const was_top = stack.at(-1) === view;
        stack.splice(stack.indexOf(view), 1);
        page.remove();
        if (was_top) show_top();
      });
    })
  ).address;
const pty = new WebSocket("/pty");
pty.binaryType = "arraybuffer";
const resize = () => {
  if (pty.readyState === WebSocket.OPEN) pty.send(`size ${term.rows} ${term.cols}`);
};
term.onResize(resize);
new ResizeObserver(() => {
  settle_theme();
  fit.fit();
}).observe(main);
const encoder = new TextEncoder();
pty.onopen = () => {
  pty.send(`size ${term.rows} ${term.cols} ${display}`);
  term.onData((text) => pty.send(encoder.encode(text)));
};
pty.onmessage = ({ data }) => {
  term.write(new Uint8Array(data), () => {
    if (pty.readyState === WebSocket.OPEN) pty.send(`ack ${data.byteLength}`);
  });
};
pty.onerror = () => term.writeln("[terminal disconnected]");
