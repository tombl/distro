// SPDX-License-Identifier: MIT
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { link_target } from "./links.js";
import { palette } from "../palette.js";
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
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
// A plain click still places the cursor or reaches the running program.
function follow(event: MouseEvent, link: string) {
  if (mac ? event.metaKey : event.ctrlKey)
    window.open(link_target(link, location), "_blank", "noopener");
}
const link_hint = {
  hover: () => (term.element!.title = (mac ? "⌘" : "Ctrl+") + "click to open"),
  leave: () => term.element!.removeAttribute("title"),
};
const term = new Terminal({
  // Search marks every match with a decoration, which xterm calls proposed.
  allowProposedApi: true,
  linkHandler: { activate: follow, ...link_hint },
  fontSize: 15,
  lineHeight: 1.2,
  // Otherwise narrowing cuts off output that has not ended its line yet.
  reflowCursorLine: true,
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
const fit = new FitAddon();
term.loadAddon(fit);
term.loadAddon(new WebLinksAddon(follow, link_hint));
const search = new SearchAddon();
term.loadAddon(search);
// The prompt reports its working directory with OSC 7 before each command.
// Programs may name the window with OSC 0 or 2 until the next prompt.
const home = "/root";
let shell_title = "Terminal";
let program_title = "";
let directory = home;
function show_title() {
  const title = program_title || shell_title;
  app.title(title, "terminal", directory);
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
  directory = path;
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
  // Control keys belong to the program, so the clipboard and Find take Shift
  // too. macOS has a separate key, and the browser already copies and pastes.
  if (mac ? event.metaKey : event.ctrlKey && event.shiftKey && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "f") open_search();
    // xterm answers the copy event with its own selection.
    else if (key === "c" && !mac) document.execCommand("copy");
    // Ctrl+Shift+V is already the browser's plain paste.
    else return mac || key !== "v";
    event.preventDefault();
    return false;
  }
  const release = release_tab && event.key === "Tab";
  release_tab = event.key === "Escape" && !event.isComposing;
  return !release;
});
addEventListener("blur", () => {
  release_tab = false;
});
// The bar appears only while searching, in the place Edit keeps its own.
const bar = document.querySelector<HTMLElement>("#search")!;
const query = bar.querySelector("input")!;
const matches = bar.querySelector("output")!;
function find(back = false, incremental = false) {
  const options = {
    incremental,
    decorations: {
      matchBackground: color("selection"),
      matchOverviewRuler: color("selection"),
      activeMatchBorder: color("accent"),
      activeMatchColorOverviewRuler: color("accent"),
    },
  };
  if (!query.value) {
    search.clearDecorations();
    term.clearSelection();
    matches.textContent = "";
  } else if (back) search.findPrevious(query.value, options);
  else search.findNext(query.value, options);
}
search.onDidChangeResults(({ resultIndex, resultCount }) => {
  if (!query.value) return;
  matches.textContent = !resultCount
    ? "No matches"
    : resultIndex < 0
      ? resultCount + " matches"
      : resultIndex + 1 + " of " + resultCount;
});
function open_search() {
  bar.hidden = false;
  query.focus();
  query.select();
}
function close_search() {
  bar.hidden = true;
  search.clearDecorations();
  term.focus();
}
query.oninput = () => find(false, true);
bar.onkeydown = (event) => {
  if (event.isComposing) return;
  if (event.key === "Escape") close_search();
  else if (event.key === "Enter" && event.target === query) find(event.shiftKey);
  else return;
  event.preventDefault();
};
bar.querySelector<HTMLButtonElement>("#previous")!.onclick = () => find(true);
bar.querySelector<HTMLButtonElement>("#next")!.onclick = () => find();
bar.querySelector<HTMLButtonElement>("#close")!.onclick = close_search;
const stack: LowlandView[] = [];
function show_top() {
  const top = stack.at(-1);
  main.inert = bar.inert = !!top;
  for (const view of stack) view.parentElement!.hidden = view !== top;
  if (top) focusView(top);
  else term.focus();
}
app.onFocus(() => {
  settle_theme();
  show_top();
});
command(main, { label: "Find", shortcut: mac ? "⌘F" : "Ctrl+Shift+F", run: open_search });
command(main, { label: "Scroll to top", run: () => term.scrollToTop() });
command(main, { label: "Scroll to bottom", run: () => term.scrollToBottom() });
command(main, { label: "Select all terminal output", run: () => term.selectAll() });
command(main, { label: "Clear scrollback", run: () => term.clear() });
term.open(main);
settle_theme();
fit.fit();
term.focus();

// Closing the terminal hangs up on the programs it runs, which ends their views.
// Only a standalone terminal needs to provide its own display.
const display =
  (await app.destination(true)) ??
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
