// SPDX-License-Identifier: MIT
import { serve } from "/display/display.js";
import { connectView, requestClose, launch, session } from "/window.js";
import { icon } from "/icons.js";

let app;
function tile(view) {
  const panel = document.createElement("section");
  panel.className = "panel";
  const caption = document.createElement("header");
  const label = document.createElement("strong");
  label.textContent = view.url;
  const close = document.createElement("button");
  close.setAttribute("aria-label", "Close");
  close.append(icon("close"));
  caption.append(icon("document"), label, close);
  connectView(
    view,
    app,
    (message) => {
      if (message.type !== "title") return;
      if (view.frame.title === view.url) view.frame.title = message.title;
      label.textContent = message.title.slice(0, 80);
      close.setAttribute("aria-label", "Close " + label.textContent);
      if (message.icon) caption.firstChild.replaceWith(icon(message.icon));
    },
    tile,
  );
  close.onclick = () => requestClose(view);
  view.closed.then(() => panel.remove());
  panel.append(caption, view);
  document.querySelector("main").append(panel);
}
// Safari 26 freezes if this frame closes during a top-level await.
async function start() {
  app = await session();
  app.title("Tiles", "tiles");
  const display = await serve(app, tile);
  for (const button of document.querySelectorAll("[data-launch]")) {
    button.onclick = () => launch("/cgi-bin/new-" + button.dataset.launch, display.address);
  }
  await launch("/cgi-bin/new-system", display.address);
  await launch("/cgi-bin/new-notes", display.address);
}
void start();
