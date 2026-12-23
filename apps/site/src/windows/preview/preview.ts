// SPDX-License-Identifier: MIT
import { palette } from "../palette.js";
import { filetype, source_language } from "../lib/filetype.js";
import type { RecordLines } from "../lib/table.js";
import { render } from "./render.js";
import { command, paletteKey, session } from "../window.js";

const main = document.querySelector("main")!;
const raw = document.querySelector<HTMLElement>(".source")!;
const pre = raw.querySelector("pre")!;
const status = document.querySelector("footer span")!;
const fit = document.querySelector<HTMLButtonElement>("#fit")!;
const params = new URLSearchParams(location.hash.slice(1));
const initial = params.get("file") || "";
let title = initial;
let override = params.get("type") || "";
const back = document.querySelector<HTMLButtonElement>("#back")!;
const page = document.querySelector<HTMLButtonElement>("#document")!;
const source = document.querySelector<HTMLButtonElement>("#source")!;
const find = document.querySelector<HTMLButtonElement>("#find")!;
type Place = { path: string; anchor?: string; scroll?: number };
const trail: Place[] = [];
let place: Place = { path: "" };
let original = "";
let navigating = false;
let markdown: MessagePort | undefined;
let dispose: (() => void) | undefined;
document.title = title || "Standard input";
const app = await session(palette);
app.title(document.title, "preview");
// An inspector in another app can follow selection without taking its keyboard.
if (document.hasFocus()) main.focus();
app.onFocus(() => {
  const target = raw.inert
    ? main.querySelector<HTMLElement>('tbody [aria-pressed="true"]')
    : raw.querySelector<HTMLElement>(".cm-content");
  (target ?? main).focus({ preventScroll: true });
});

let wrap: ((enabled: boolean) => void) | undefined;
let wrapped = true;

command(document, {
  label: "Back",
  shortcut: "Alt+←",
  enabled: () => !back.hidden,
  run: () => back.click(),
});
command(document, { label: "Find", enabled: () => !find.hidden, run: () => find.click() });
command(document, {
  get label() {
    return "Show " + (raw.inert ? "source" : page.textContent!.toLowerCase());
  },
  enabled: () => !page.parentElement!.hidden && !source.disabled,
  run: () => (raw.inert ? source : page).click(),
});
command(document, {
  get label() {
    return wrapped ? "Disable line wrapping" : "Enable line wrapping";
  },
  enabled: () => !!wrap && !raw.inert,
  run() {
    wrapped = !wrapped;
    wrap?.(wrapped);
  },
});
command(document, {
  get label() {
    return fit.ariaPressed === "true" ? "Actual size" : "Fit image";
  },
  enabled: () => !fit.hidden,
  run: () => fit.click(),
});
function shortcut(event: KeyboardEvent) {
  if (paletteKey(event)) {
    event.preventDefault();
    app.showCommands();
    return;
  }
  if (event.target instanceof HTMLInputElement) return;
  if (event.altKey && event.key === "ArrowLeft" && !back.hidden) {
    event.preventDefault();
    back.click();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === "q") app.close();
  if (event.key !== "g" && event.key !== "G") return;
  if (raw.inert && markdown) return markdown.postMessage(event.key);
  const scroller = raw.inert
    ? (main.querySelector("iframe")?.contentDocument?.scrollingElement ??
      main.querySelector(".scroll") ??
      main)
    : (raw.querySelector(".cm-scroller") ?? raw);
  if (event.key === "g") scroller.scrollTop = 0;
  if (event.key === "G") scroller.scrollTop = scroller.scrollHeight;
}
addEventListener("keydown", shortcut);

function image_type(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return "";
}

function hex(bytes: Uint8Array) {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = Array.from(bytes.subarray(i, i + 16));
    const digits = row.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    lines.push(i.toString(16).padStart(8, "0") + "  " + digits.padEnd(47) + "  " + ascii);
  }
  pre.textContent = lines.join("\n");
}

// Keep the original Markdown for Back, including a one-shot pipe. All other
// entries are paths relative to the initial directory, plus a reading position.
async function navigate(next: Place, returning = false) {
  if (navigating) return;
  navigating = true;
  try {
    const response = next.path
      ? await fetch("/follow", { method: "POST", body: next.path })
      : new Response(original);
    if (!response.ok) throw Error(await response.text());
    if (returning) trail.pop();
    else {
      trail.push({ path: place.path, scroll: place.scroll });
    }
    place = next;
    title = next.path.split("/").pop() || initial;
    override = next.path ? "" : params.get("type") || "";
    document.title = title || "Standard input";
    app.title(document.title, "preview", next.path);
    markdown?.close();
    markdown = undefined;
    dispose?.();
    dispose = undefined;
    pre.textContent = "";
    raw.inert = false;
    raw.replaceChildren(pre);
    raw.scrollTop = 0;
    main.replaceChildren(raw);
    main.focus({ preventScroll: true });
    back.hidden = !trail.length;
    page.parentElement!.hidden = find.hidden = fit.hidden = true;
    wrap = undefined;
    page.onclick = source.onclick = find.onclick = fit.onclick = null;
    await read(response);
  } catch (error) {
    status.textContent = next.path + " · " + (error instanceof Error ? error.message : error);
  } finally {
    navigating = false;
  }
}
back.onclick = () => {
  const previous = trail.at(-1);
  if (previous) void navigate(previous, true);
};

async function render_text(summary: string) {
  const text = pre.textContent;
  const ext = filetype(title, text, override);
  let record: RecordLines | undefined;
  const rendered = render(
    text,
    ext,
    shortcut,
    (range) => {
      record = range;
      status.textContent = !range
        ? summary
        : range.first === range.last
          ? "Line " + range.first
          : "Lines " + range.first + "–" + range.last;
    },
    {
      ...place,
      connected(port) {
        markdown = port;
      },
      follow(href, scroll) {
        place.scroll = scroll;
        const [target, hash] = href.split("#", 2);
        try {
          const path = decodeURIComponent(target!.split("?", 1)[0]!);
          if (!path || path.startsWith("/") || path.includes("\0")) throw Error();
          if (!place.path) original = text;
          const directory = place.path.slice(0, place.path.lastIndexOf("/") + 1);
          void navigate({ path: directory + path, anchor: decodeURIComponent(hash ?? "") });
        } catch {
          status.textContent = "Invalid file link · " + href;
        }
      },
    },
  );
  // Only a live stream can already have a reader. Removing CodeMirror on
  // Back can leave a collapsed selection in the new document in Chromium.
  const selection = getSelection();
  const reading =
    !navigating &&
    (raw.scrollTop > 0 ||
      (selection && !selection.isCollapsed && selection.containsNode(pre, true)));
  let reader: ReturnType<typeof import("./reader.js").reader> | undefined;

  function show(plain: boolean) {
    raw.inert = !plain;
    find.hidden = !plain || !reader;
    if (rendered) {
      // Keep the live document and its scroll position when switching to Source.
      rendered.inert = plain;
      page.setAttribute("aria-pressed", String(!plain));
      source.setAttribute("aria-pressed", String(plain));
    }
  }
  if (rendered) {
    main.append(rendered);
    page.textContent = rendered.tagName === "SECTION" ? "Table" : "Page";
    page.parentElement!.hidden = false;
    show(!!reading);
  }
  // Start fetching alongside the rendered document. Don't load grammars for logs.
  const module = rendered || source_language(ext) ? import("./reader.js").catch(() => null) : null;
  async function prepare() {
    if (reader || !module || reading) return;
    const loaded = await module;
    if (!loaded || (rendered && !rendered.isConnected)) return;
    reader = loaded.reader(raw, text, ext, wrapped, find);
    dispose = reader.destroy;
    pre.remove();
    pre.textContent = "";
    // Let CodeMirror measure its final width and gutter before revealing it.
    await new Promise(requestAnimationFrame);
  }
  wrap = (enabled) => {
    if (reader) reader.wrap(enabled);
    else pre.classList.toggle("wrap", enabled);
  };
  if (!rendered) {
    if (module && !reading) {
      raw.inert = true;
      status.textContent = "Opening source…";
      await prepare();
      show(true);
      if (document.activeElement === main) reader?.focus();
    }
  } else {
    page.onclick = () => {
      if (!raw.inert) {
        show(false);
        const selected = rendered.querySelector<HTMLButtonElement>('tbody [aria-pressed="true"]');
        (selected ?? main).focus({ preventScroll: true });
      }
    };
    source.onclick = async () => {
      if (!raw.inert) return;
      source.disabled = true;
      try {
        await prepare();
        if (!rendered.isConnected) return;
        reader?.reveal(record);
        show(true);
        if (reader) reader.focus();
        else main.focus();
      } finally {
        source.disabled = false;
      }
    };
  }
  pre.hidden = false;
}

async function read(response: Response) {
  if (!response.ok || !response.body) throw Error("Could not open input");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  // HTTP chunks can split a signature. Don't hold back a short line from a pipe.
  let head = new Uint8Array();
  while (head.length < 12 && (head[0] === 0x89 || !head.includes(10))) {
    const { done, value } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(head.length + value.length);
    joined.set(head);
    joined.set(value, head.length);
    head = joined;
  }
  const type = override ? "text" : image_type(head) || (head.includes(0) ? "hex" : "text");
  // Short inputs finish before we paint an intermediate plain-text copy.
  pre.hidden = type === "text";
  let reveal: number | undefined;
  if (type === "text") {
    wrap = (enabled) => pre.classList.toggle("wrap", enabled);
    wrap(wrapped);
    if (response.headers.has("X-Stream")) {
      reveal = window.setTimeout(() => {
        pre.hidden = false;
      }, 120);
    }
  }
  const limit = type === "hex" ? 65536 : type === "text" ? 4 << 20 : 16 << 20;
  let size = 0,
    lines = 0,
    last = 0,
    limited = false;
  let bytes = head;
  while (bytes.length) {
    limited = size + bytes.length > limit;
    bytes = bytes.subarray(0, limit - size);
    size += bytes.length;
    if (type === "text") {
      pre.append(decoder.decode(bytes, { stream: true }));
      for (const byte of bytes) if (byte === 10) lines++;
      last = bytes[bytes.length - 1] ?? last;
    } else chunks.push(bytes);
    status.textContent = size.toLocaleString() + " bytes · Reading…";
    if (limited) {
      await reader.cancel();
      break;
    }
    const { done, value } = await reader.read();
    if (done) break;
    bytes = new Uint8Array(value);
  }
  clearTimeout(reveal);
  const count = size.toLocaleString() + (size === 1 ? " byte" : " bytes");
  const suffix = limited ? " · Truncated" : "";
  if (type === "text") {
    pre.append(decoder.decode());
    if (size && last !== 10) lines++;
    const summary =
      lines.toLocaleString() + (lines === 1 ? " line · " : " lines · ") + count + suffix;
    if (!limited) {
      try {
        await render_text(summary);
      } catch (error) {
        raw.inert = pre.hidden = false;
        status.textContent = "Source · " + String(error);
        return;
      }
    } else {
      pre.hidden = false;
    }
    status.textContent = summary;
  } else if (type === "hex") {
    hex(new Uint8Array(await new Blob(chunks).arrayBuffer()));
    status.textContent = "Hex · " + count + suffix;
  } else {
    if (limited) throw Error("Image exceeds 16 MiB");
    const img = new Image();
    img.alt = document.title;
    img.src = URL.createObjectURL(new Blob(chunks, { type }));
    dispose = () => URL.revokeObjectURL(img.src);
    await img.decode();
    main.replaceChildren(img);
    fit.hidden = false;
    fit.onclick = () => {
      fit.ariaPressed = String(img.classList.toggle("fit"));
    };
    fit.click();
    img.onclick = () => fit.click();
    status.textContent = img.naturalWidth + " × " + img.naturalHeight + " · " + count;
  }
}

fetch("/data")
  .then(read)
  .catch((error) => {
    status.textContent = String(error);
  });
