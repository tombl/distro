// SPDX-License-Identifier: MIT
import { contextMenu, type MenuItem } from "../lib/menu.js";
import { palette } from "../palette.js";
import { command, session } from "../window.js";
import { Samples, ticks } from "./data.js";

const app = await session(palette);
const file = new URLSearchParams(location.hash.slice(1)).get("file");
const chart = document.querySelector("canvas")!;
const ctx = chart.getContext("2d")!;
const readout = document.getElementById("readout")!;
const message = document.getElementById("message")!;
const output = document.querySelector("output")!;
const samples = new Samples();
const { rows } = samples;
const style = getComputedStyle(document.body);
const scheme = matchMedia("(prefers-color-scheme: dark)");
let selected: number | undefined;
let left = 0,
  right = 0;
let drawing = 0;
let reading = true;
let failure = "";
app.title(file ? "Plot · " + file : "Plot", "plot");
app.onFocus(() => chart.focus());
if (document.hasFocus()) chart.focus();

const number = (x: number) => (+x.toPrecision(12)).toString();
const color = (name: string) => style.getPropertyValue("--" + name).trim();
function paint() {
  drawing = 0;
  const { labels } = samples;
  const n = rows.length;
  if (!n) {
    if (!reading) message.textContent = failure || "No numeric samples";
    output.textContent = reading ? "Reading…" : "";
    return;
  }
  message.hidden = true;
  const index = selected ?? n - 1;
  const row = rows[index]!;
  if (readout.hidden) {
    readout.hidden = false;
    for (const [i, name] of labels.entries()) {
      const label = document.createElement("div");
      const text = document.createElement("span");
      text.textContent = name;
      label.style.setProperty("--series", "var(--line-" + i + ")");
      label.append(text, document.createElement("b"));
      readout.append(label);
    }
  }
  for (const [i, b] of readout.querySelectorAll("b").entries()) {
    b.textContent = number(row[i]!);
    b.title = String(row[i]);
  }
  chart.setAttribute("aria-valuemax", String(n));
  chart.setAttribute("aria-valuenow", String(index + 1));
  chart.setAttribute("aria-valuetext", labels.map((label, i) => label + " " + row[i]).join(", "));
  output.classList.toggle("error", !!failure);
  output.textContent =
    failure ||
    (selected === undefined ? "" : (index + 1).toLocaleString() + " of ") +
      n.toLocaleString() +
      (n === 1 ? " sample" : " samples") +
      (reading ? " · Reading…" : "");

  const w = chart.clientWidth,
    h = chart.clientHeight,
    scale = devicePixelRatio;
  if (!w || !h) return;
  const width = Math.round(w * scale),
    height = Math.round(h * scale);
  if (chart.width !== width || chart.height !== height) {
    chart.width = width;
    chart.height = height;
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = "12px system-ui, sans-serif";
  const { xmin, xmax, ymin, ymax } = samples;
  const yt = ticks(ymin, ymax, Math.floor(h / 50));
  const measure = (x: number) => ctx.measureText(number(x)).width;
  left = Math.ceil(Math.max(...yt.map(measure))) + 20;
  right = w - 13;
  const top = 12,
    bottom = h - 28;
  if (right < left || bottom < top) return;
  const x = (v: number) =>
    left + (xmax === xmin ? 0.5 : (v - xmin) / (xmax - xmin)) * (right - left);
  const y = (v: number) =>
    bottom - (ymax === ymin ? 0.5 : (v - ymin) / (ymax - ymin)) * (bottom - top);
  ctx.lineWidth = 1;
  ctx.fillStyle = color("muted");
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of yt) {
    const yy = Math.round(y(v)) + 0.5;
    ctx.fillText(number(v), left - 9, yy);
    ctx.strokeStyle = color(v === 0 ? "edge" : "rule");
    ctx.beginPath();
    ctx.moveTo(left, yy);
    ctx.lineTo(right, yy);
    ctx.stroke();
  }
  const step = Math.max(62, measure(xmin) + 20, measure(xmax) + 20);
  const xt = ticks(xmin, xmax, Math.floor((right - left) / step));
  ctx.textAlign = "center";
  let last = 0;
  for (const v of xt) {
    const half = measure(v) / 2;
    const xx = Math.min(w - half - 8, Math.max(half + 6, x(v)));
    if (xx - half > last) {
      ctx.fillText(number(v), xx, h - 11);
      last = xx + half + 6;
    }
  }
  const pos = x(row[0]!);
  if (selected !== undefined) {
    ctx.strokeStyle = color("edge");
    ctx.beginPath();
    ctx.moveTo(pos, top);
    ctx.lineTo(pos, bottom);
    ctx.stroke();
  }
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  const keys = readout.querySelectorAll("div");
  for (let j = 1; j < labels.length; j++) {
    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(keys[j]!, "::before").borderTopColor;
    ctx.beginPath();
    for (const point of rows) ctx.lineTo(x(point[0]!), y(point[j]!));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(pos, y(row[j]!), 3.75, 0, 2 * Math.PI);
    ctx.fill();
  }
}

function schedule() {
  if (!drawing) drawing = requestAnimationFrame(paint);
}

chart.onpointermove = chart.onpointerdown = (e: PointerEvent) => {
  if (!rows.length) return;
  let best = Infinity;
  const { xmin, xmax } = samples;
  const value =
    xmin +
    ((e.clientX - chart.getBoundingClientRect().left - left) / (right - left)) * (xmax - xmin);
  for (let i = 0; i < rows.length; i++) {
    const distance = Math.abs(rows[i]![0]! - value);
    if (distance < best) {
      selected = i;
      best = distance;
    }
  }
  schedule();
};
chart.onpointerleave = (event) => {
  if (event.pointerType !== "mouse") return;
  selected = undefined;
  schedule();
};
document.onkeydown = (e) => {
  if (e.target !== chart && e.target !== document.body) return;
  if (!rows.length || e.ctrlKey || e.altKey || e.metaKey) return;
  const i = selected ?? rows.length - 1;
  switch (e.key) {
    case "Home":
      selected = 0;
      break;
    case "End":
    case "Escape":
      selected = undefined;
      break;
    case "ArrowLeft":
    case "ArrowDown":
      selected = Math.max(0, i - 1);
      break;
    case "ArrowRight":
    case "ArrowUp":
      selected = Math.min(rows.length - 1, i + 1);
      break;
    default:
      return;
  }
  e.preventDefault();
  schedule();
};
const actions: MenuItem[] = [
  {
    label: "First sample",
    menuLabel: "First",
    shortcut: "Home",
    enabled: () => !!rows.length,
    run: () => {
      selected = 0;
      schedule();
    },
  },
  {
    label: "Latest sample",
    menuLabel: "Latest",
    shortcut: "End",
    enabled: () => !!rows.length,
    run: () => {
      selected = undefined;
      schedule();
    },
  },
];
for (const [label, menuLabel, key] of [
  ["Go to minimum value", "Minimum", "ymin"],
  ["Go to maximum value", "Maximum", "ymax"],
] as const) {
  actions.push({
    label,
    menuLabel,
    enabled: () => rows.length > 1 && samples.ymin !== samples.ymax,
    run() {
      // Column zero is the x coordinate. Compare values across all series.
      selected = rows.findIndex((row) => row.includes(samples[key], 1));
      schedule();
    },
  });
}
for (const action of actions) command(chart, action);
contextMenu(chart, () => actions);
new ResizeObserver(schedule).observe(chart);
scheme.onchange = schedule;

try {
  const response = await fetch("/data");
  if (!response.ok || !response.body) throw Error("Cannot read data");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      samples.push(value ?? "", done);
      if (done) break;
      schedule();
    }
  } finally {
    void reader.cancel();
  }
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
}
reading = false;
schedule();
