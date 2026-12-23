// SPDX-License-Identifier: MIT
// The page that scripts/native.ts serves. It embeds each offered window as a
// workspace would. Its display host relays every port to the helper process.
import { serve, type LowlandView } from "./display.js";
import { connectView, focusView, requestClose } from "../windows/window.js";

const main = document.querySelector("main")!;
const status = document.querySelector("output")!;

const ports = new Map<string, MessagePort>();
function attach(id: string, port: MessagePort) {
  ports.set(id, port);
  // A page only ever sends one message on a port, to close it.
  port.onmessage = () => post("close/" + id);
}
const post = (path: string) => fetch("/" + path, { method: "POST" });

function receive(id: string, data: Record<string, unknown> | null) {
  const port = ports.get(id);
  if (!port) return;
  if (typeof data?.connection === "string") {
    const { port1, port2 } = new MessageChannel();
    attach(data.connection, port1);
    port.postMessage({ ...data, connection: port2 }, [port2]);
  } else port.postMessage(data);
  if (!data || "ended" in data) ports.delete(id);
}

function open(view: LowlandView) {
  const section = document.createElement("section");
  const header = document.createElement("header");
  const title = document.createElement("span");
  const close = document.createElement("button");
  title.textContent = view.url;
  close.textContent = "Close";
  close.onclick = () => requestClose(view);
  connectView(view, host, (message) => {
    if (message.type !== "title") return;
    title.textContent = document.title = view.frame.title = message.title;
  });
  header.append(title, close);
  section.append(header, view);
  main.append(section);
  view.frame.addEventListener("load", () => focusView(view), { once: true });
  view.closed.then(() => section.remove());
}

const host = {
  listen(port: MessagePort) {
    const id = crypto.randomUUID();
    attach(id, port);
    void post("listen/" + id);
  },
};

const events = await post("events");
if (!events.ok) status.textContent = await events.text();
else {
  void serve(host, open);
  let text = "";
  try {
    for await (const chunk of events.body!.pipeThrough(new TextDecoderStream())) {
      const lines = (text + chunk).split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        const { id, data } = JSON.parse(line);
        receive(id, data);
      }
    }
  } catch {}
  // The helper ends the stream when its program exits.
  main.remove();
  status.textContent = "The program has exited.";
}
