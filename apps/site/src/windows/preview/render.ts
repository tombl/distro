// SPDX-License-Identifier: MIT
import { dsvFormat } from "d3-dsv";
import { marked } from "marked";
import { data_table, type RecordLines } from "../lib/table.js";

function rows(text: string, separator: string) {
  let total = 0;
  return dsvFormat(separator).parseRows(text, (cells, i) => {
    total += cells.length;
    if (i > 10000 || total > 50000) throw Error("Table exceeds 10,000 rows or 50,000 cells");
    return cells;
  });
}

export function render(
  text: string,
  extension: string,
  shortcut: (event: KeyboardEvent) => void,
  select: (range?: RecordLines) => void,
  links: MarkdownLinks,
) {
  switch (extension) {
    case "md":
    case "markdown":
      return document_view(marked.parse(text, { async: false }), "Markdown", shortcut, links);
    case "html":
    case "htm":
      return document_view(text, "HTML", shortcut);
    case "csv":
      return spreadsheet(rows(text, ","), select);
    case "tsv":
      return spreadsheet(rows(text, "\t"), select);
  }
  if (extension) return;
  // Avoid treating an isolated comma in a log line as a table.
  const first = text.trimStart().split("\n", 1)[0]!;
  for (const delimiter of ["\t", ","]) {
    if (!first.includes(delimiter)) continue;
    const data = rows(text, delimiter);
    const width = data[0]?.length ?? 0;
    if (data.length >= 3 && width > 1 && data.every((row) => row.length === width))
      return spreadsheet(data, select);
  }
}

function spreadsheet(data: string[][], select: (range?: RecordLines) => void) {
  const section = document.createElement("section");
  section.innerHTML =
    '<div class="scroll"><table class="rows"><thead></thead><tbody></tbody></table></div>';
  data_table(section, { select })(data);
  return section;
}

const typography = `
  :root { color-scheme: light dark; }
  body { margin: 0 auto; padding: clamp(16px,4vw,40px); max-width: 68ch;
    font: 16px/1.55 system-ui; color: light-dark(#252524,#ececef); overflow-wrap: anywhere; }
  body > :first-child { margin-top: 0; }
  h1,h2,h3 { line-height: 1.2; letter-spacing: -.025em; margin: 1.4em 0 .5em; }
  h1 { font-size: 1.8em; } h2 { font-size: 1.4em; }
  a { color: light-dark(#254bba,#adc5ff); text-underline-offset: .16em; }
  a[aria-disabled] { color: inherit; text-decoration: underline dotted; cursor: help; }
  pre,code { background: #8882; border-radius: 4px; padding: .12em .28em; font-size: .91em; }
  pre { overflow: auto; padding: 1em; } pre code { padding: 0; background: none; font-size: inherit; }
  @media (max-width: 500px) { pre { white-space: pre-wrap; } }
  blockquote { margin-inline: 0; padding-left: 1em; border-left: 3px solid #8886; }
  table { border-collapse: collapse; } td,th { padding: .25em .6em; border: 1px solid #8885; }
  img { max-width: 100%; }
`;

interface MarkdownLinks {
  follow(href: string, scroll: number): void;
  connected(port: MessagePort): void;
  anchor?: string;
  scroll?: number;
}

// Elements that load or navigate by themselves, or change a checked link.
const active = "script,meta,base,iframe,object,embed,link,area,template,set,animate";

// Runs on an opaque origin. WebKit blocks even parent-installed click handlers
// inside a scriptless sandbox. Only this small adapter gets a CSP nonce.
function markdown_page(remove: string) {
  document.currentScript!.remove();
  window.onmessage = (event) => {
    if (event.source !== parent || !event.ports[0]) return;
    window.onmessage = null;
    const port = event.ports[0];
    const { html, anchor, scroll } = event.data;
    const template = document.createElement("template");
    template.innerHTML = html;
    const tree = template.content;
    // Parsing the serialised tree again can turn text inside a style into elements.
    for (const element of tree.querySelectorAll(remove)) element.remove();
    for (const link of tree.querySelectorAll("a[data-file]")) {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        port.postMessage({ href: link.getAttribute("href"), scroll: window.scrollY });
      });
      link.addEventListener("auxclick", (e) => e.preventDefault());
    }
    document.body.replaceChildren(tree);
    // Firefox may reset scroll during the initial layout of a new frame.
    requestAnimationFrame(() => {
      if (anchor) document.getElementById(anchor)?.scrollIntoView();
      else if (scroll) document.scrollingElement!.scrollTop = scroll;
    });
    window.onkeydown = (e) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        !e.isComposing &&
        (e.key.toLowerCase() === "p" || (e.ctrlKey && e.key === " "))
      ) {
        e.preventDefault();
        port.postMessage({ key: "P", ctrlKey: true, shiftKey: true });
        return;
      }
      if (e.ctrlKey || e.metaKey || e.isComposing) return;
      if (e.altKey ? e.key !== "ArrowLeft" : !["g", "G", "q"].includes(e.key)) return;
      e.preventDefault();
      port.postMessage({ key: e.key });
    };
    port.onmessage = (e) => window.scrollTo(0, e.data === "g" ? 0 : document.body.scrollHeight);
  };
}

function document_view(
  html: string,
  title: string,
  shortcut: (event: KeyboardEvent) => void,
  links?: MarkdownLinks,
) {
  const frame = document.createElement("iframe");
  frame.title = title;
  const nonce = crypto.randomUUID();
  frame.sandbox.add(
    links ? "allow-scripts" : "allow-same-origin",
    "allow-popups",
    "allow-popups-to-escape-sandbox",
  );
  const script = links ? `<script nonce="${nonce}">(${markdown_page})("${active}")<\/script>` : "";
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src 'nonce-${nonce}'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>${typography}${links ? document.getElementById("syntax")!.textContent : ""}</style><body>${script}`;
  frame.onload = async () => {
    frame.onload = null;
    const doc = links ? document : frame.contentDocument!;
    const template = doc.createElement("template");
    template.innerHTML = html;
    const tree = template.content;
    for (const element of tree.querySelectorAll(active)) element.remove();
    for (const field of tree.querySelectorAll("input,textarea,select,button"))
      field.setAttribute("disabled", "");
    for (const el of tree.querySelectorAll("[contenteditable]"))
      el.removeAttribute("contenteditable");
    for (const heading of tree.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
      if (!heading.id)
        heading.id = heading.textContent
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_ -]/gu, "")
          .replace(/ +/g, "-");
    }
    for (const link of tree.querySelectorAll("a")) {
      link.removeAttribute("data-file");
      link.removeAttribute("ping");
      link.removeAttribute("download");
      link.removeAttributeNS("http://www.w3.org/1999/xlink", "href");
      const href = link.getAttribute("href")?.trim();
      if (!href) {
        link.removeAttribute("href");
        continue;
      }
      if (/^https?:\/\//i.test(href)) {
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
      } else if (href.startsWith("#")) {
        // A relative fragment in srcdoc otherwise resolves against the app's URL.
        link.setAttribute("href", "about:srcdoc" + href);
        link.removeAttribute("target");
      } else if (links && !/^(?:[a-z][a-z0-9+.-]*:|[/?\\])/i.test(href)) {
        link.removeAttribute("target");
        link.setAttribute("data-file", "");
      } else {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
        link.setAttribute("title", "Unavailable in preview · " + href);
      }
    }
    if (!links) {
      doc.body.replaceChildren(tree);
      doc.addEventListener("keydown", shortcut);
      return;
    }
    if (tree.querySelector("pre > code[class]")) {
      const reader = await import("./reader.js").catch(() => null);
      reader?.highlight(tree);
    }
    if (!frame.isConnected) return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      if (!frame.isConnected) return;
      if (typeof data.href === "string") links.follow(data.href, data.scroll);
      else
        shortcut(
          new KeyboardEvent("keydown", {
            key: data.key,
            altKey: data.key === "ArrowLeft",
            ctrlKey: data.ctrlKey,
            shiftKey: data.shiftKey,
          }),
        );
    };
    links.connected(port1);
    frame.contentWindow!.postMessage(
      { html: template.innerHTML, anchor: links.anchor, scroll: links.scroll },
      "*",
      [port2],
    );
  };
  return frame;
}
