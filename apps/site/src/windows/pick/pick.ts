// SPDX-License-Identifier: MIT
import { palette } from "../palette.js";
import { listbox } from "../lib/listbox.js";
import { command, session } from "../window.js";

const input = document.querySelector("input")!;
const choose = document.querySelector("button")!;
const list = document.querySelector("main")!;
const items = document.getElementById("items")!;
const message = document.getElementById("message")!;
const app = await session(palette);
app.title("Pick", "pick");
app.onFocus(() => input.focus());
input.focus();

const records: string[] = [];
let sending = false;
let terms: string[] = [];

const choices = listbox<number>(list, {
  input,
  virtual: items,
  label: (index) => records[index]!,
  activate: submit,
  render(item, index) {
    const value = records[index]!;
    const text = document.createElement("span");
    if (value === "") text.textContent = "(empty line)";
    else if (!terms.length) text.textContent = value;
    else {
      const lower = value.toLowerCase();
      const hits = terms.map((term) => [lower.indexOf(term), term.length] as const);
      let offset = 0;
      for (const [start, length] of hits.sort((a, b) => a[0] - b[0])) {
        if (start < offset) continue;
        const mark = document.createElement("mark");
        mark.textContent = value.slice(start, start + length);
        text.append(value.slice(offset, start), mark);
        offset = start + length;
      }
      text.append(value.slice(offset));
    }
    item.append(text);
  },
});

function filter() {
  terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
  const matches: number[] = [];
  for (const [i, text] of records.entries()) {
    const lower = text.toLowerCase();
    if (terms.every((term) => lower.includes(term))) matches.push(i);
  }
  message.classList.remove("error");
  message.hidden = matches.length > 0;
  message.textContent = "No matches";
  choose.disabled = !matches.length || sending;
  choices.set(matches, 0);
}

async function submit(index: number | undefined) {
  if (sending || index === undefined) return;
  sending = choose.disabled = true;
  try {
    const response = await fetch("/select", { method: "POST", body: String(index) });
    if (!response.ok) throw new Error(await response.text());
  } catch (error) {
    sending = choose.disabled = false;
    message.hidden = false;
    message.textContent = String(error);
    message.classList.add("error");
  }
}

command(document, {
  label: "Choose",
  shortcut: "Enter",
  enabled: () => !choose.disabled,
  run: () => choose.click(),
});
command(input, {
  label: "Clear filter",
  shortcut: "Esc",
  enabled: () => !!input.value,
  run: () => {
    input.value = "";
    filter();
  },
});
input.oninput = filter;
document.addEventListener("keydown", (event) => {
  // WebKit can deliver the first key to the document while activating a pane.
  if (event.target === document.body) choices.keydown(event);
  else if (event.target !== input) return;
  if (event.defaultPrevented || event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  if (!input.value) app.close();
  else {
    input.value = "";
    filter();
  }
});
choose.onclick = () => void submit(choices.current);
try {
  const response = await fetch("/data");
  if (!response.ok) throw new Error(await response.text());
  const values = (await response.text()).split(location.hash === "#0" ? "\0" : "\n");
  values.pop(); // The guest terminates the final record, including an empty one.
  for (const line of values) records.push(line.replaceAll("\n", " ↵ ").replaceAll("\r", "␍"));

  filter();
} catch (error) {
  message.hidden = false;
  message.textContent = String(error);
}
