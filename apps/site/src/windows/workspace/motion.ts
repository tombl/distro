// SPDX-License-Identifier: MIT
import type { Box } from "./layout.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const moving = new Map<HTMLElement, Body>();
let frame = 0;
type Draw = (box: Box, done: boolean) => void;
type Body = { box: Box; velocity: Box; target: Box; time: number; draw: Draw };

// Exact critically damped spring. Integrating in seconds gives the same path
// on high refresh displays and after a missed frame. Retarget in place.
function tick(now: number) {
  frame = 0;
  const rate = 32;
  for (const [el, body] of moving) {
    if (!el.isConnected || el.hidden) {
      moving.delete(el);
      continue;
    }
    const { box, velocity, target, draw } = body;
    const dt = Math.max(0, (now - body.time) / 1000);
    body.time = now;
    const decay = Math.exp(-rate * dt);
    let done = true;
    for (const k of ["x", "y", "w", "h"] as const) {
      const delta = box[k] - target[k];
      const slope = velocity[k] + rate * delta;
      box[k] = target[k] + (delta + slope * dt) * decay;
      velocity[k] = (velocity[k] - rate * slope * dt) * decay;
      if (Math.abs(box[k] - target[k]) > 0.15 || Math.abs(velocity[k]) > 5) done = false;
    }
    if (done || reduced.matches) {
      moving.delete(el);
      draw(target, true);
    } else draw(box, false);
  }
  if (moving.size && !frame) frame = requestAnimationFrame(tick);
}

export function stop(el: HTMLElement) {
  moving.delete(el);
}

export function spring(el: HTMLElement, start: Box, target: Box, draw: Draw) {
  const current = moving.get(el);
  if (
    reduced.matches ||
    (!current &&
      start.x === target.x &&
      start.y === target.y &&
      start.w === target.w &&
      start.h === target.h)
  ) {
    stop(el);
    draw(target, true);
    return;
  }
  const body = current ?? {
    box: { ...start },
    velocity: { x: 0, y: 0, w: 0, h: 0 },
    time: performance.now(),
    target,
    draw,
  };
  body.target = target;
  body.draw = draw;
  moving.set(el, body);
  draw(body.box, false);
  if (!frame) frame = requestAnimationFrame(tick);
}
