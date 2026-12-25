// SPDX-License-Identifier: MIT

import { stripVTControlCharacters } from "node:util";
import type { Artifact, BuildEvent } from "../build/index.ts";
import type { Exec, Source } from "../build/value.ts";

interface Output {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(text: string): unknown;
}

// Collapse tree operations to the direct build steps they depend on. The
// scheduler supplies the keys later, once those inputs have been realized.
function plan(target: Artifact) {
  const parents = new Map<Exec, Set<Exec>>();
  const todo: (Exec | undefined)[] = [undefined];
  while (todo.length) {
    const parent = todo.pop();
    const seen = new Set<Source>();
    const nodes = [parent?.root ?? target];
    while (nodes.length) {
      const { source } = nodes.pop()!;
      if (seen.has(source)) continue;
      seen.add(source);
      switch (source.kind) {
        case "exec":
          if (!parents.has(source)) {
            parents.set(source, new Set());
            todo.push(source);
          }
          if (parent) parents.get(source)!.add(parent);
          break;
        case "tree":
          for (const [, child] of source.entries) nodes.push(child);
          break;
        case "union":
        case "merge":
          for (const child of source.trees) nodes.push(child);
          break;
        case "select":
          nodes.push(source.tree);
          break;
        case "image":
          nodes.push(source.image);
          break;
        // The steps in what it makes appear once the file is built.
        case "derive":
          nodes.push(source.file);
          break;
      }
    }
  }
  return parents;
}

function clean(text: string) {
  return stripVTControlCharacters(text).replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

// Reserve the final column so redrawing the footer never wraps onto a new row.
function clip(text: string, width: number) {
  let used = 0;
  let end = 0;
  for (const char of text) {
    used += char.codePointAt(0)! < 0x1100 ? 1 : 2;
    if (used > width) break;
    end += char.length;
  }
  return text.slice(0, end);
}

const palette = [36, 34, 35, 32, 33];
const elapsed = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const name = (step: Exec) => clean(step.label || step.argv[0]!);

export function progress(
  options: { plain?: boolean; quiet?: boolean; verbose?: boolean },
  target: Artifact,
  out: Output = process.stderr,
) {
  const live = !options.plain && out.isTTY && process.env.TERM !== "dumb" && !options.quiet;
  const color = live && process.env.NO_COLOR === undefined;
  const paint = (code: number, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const parents = live ? plan(target) : new Map<Exec, Set<Exec>>();
  const keys = new Map<Exec, string>();
  const steps = new Map<string, Exec>();
  const jobs = new Map<
    string,
    { prefix: string; start: number; decoder: TextDecoder; partial: string }
  >();
  const finished = new Set<string>();
  let width = 0;
  for (const step of parents.keys()) width = Math.min(24, Math.max(width, name(step).length));
  let rows = 0;
  let paused = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let scrollback = "";

  function clear() {
    const erase = rows ? `\x1b[${rows}A\r\x1b[J` : "";
    if (erase || scrollback) out.write(erase + scrollback);
    scrollback = "";
    rows = 0;
  }

  const started = performance.now();
  let hits = 0;

  // Follow a single chain up to the first fork. A step with several
  // consumers is useful to see first when only a few rows fit.
  function dependants(step: Exec) {
    const path: string[] = [];
    for (;;) {
      const next = parents.get(step);
      if (!next?.size) break;
      if (next.size > 1) {
        path.push([...next].map(name).join(", "));
        break;
      }
      step = next.values().next().value!;
      path.push(name(step));
    }
    return path.length ? "  → " + path.join(" → ") : "";
  }

  function draw() {
    if (paused || !live) return;
    clear();
    const now = performance.now();
    if (!jobs.size || now - started < 1000) return;
    const columns = (out.columns || 80) - 1;
    const limit = Math.max(1, Math.min(8, Math.floor((out.rows || 24) / 3)));
    const fanout = (step: Exec) => parents.get(step)?.size ?? 0;
    const active = [...jobs]
      .filter(([, job]) => now - job.start >= 1000)
      .map(([key, job]) => ({ step: steps.get(key)!, start: job.start }))
      .sort((a, b) => fanout(b.step) - fanout(a.step))
      .slice(0, limit - 1);
    const lines = active.map(({ step, start }) => {
      const label = name(step).padEnd(width);
      const time =
        Math.floor((now - start) / 1000)
          .toString()
          .padStart(3) + "s";
      const row = clip(label + " " + time + dependants(step), columns);
      return row.slice(0, label.length) + paint(2, row.slice(label.length));
    });
    // Different recipes can resolve to the same key. Count each such
    // step once, including queued steps which already have a key.
    const total = parents.size - keys.size + steps.size;
    const waiting = total - finished.size - jobs.size;
    const more = jobs.size - lines.length;
    const status = [
      `${finished.size}/${total} done`,
      `${jobs.size} running` + (lines.length && more ? ` (${more} more)` : ""),
      waiting && `${waiting} waiting`,
      hits && `${hits} cached`,
    ].filter(Boolean);
    lines.push(paint(2, clip(status.join(" · "), columns)));
    rows = lines.length;
    out.write(lines.join("\n") + "\n");
  }

  function log(key: string, chunk?: Uint8Array) {
    const job = jobs.get(key);
    if (!job) return;
    const parts = (job.partial + job.decoder.decode(chunk, { stream: !!chunk })).split(/\r\n?|\n/);
    job.partial = parts.pop()!;
    if (!chunk || job.partial.length > 8192) {
      if (job.partial) parts.push(job.partial);
      job.partial = "";
    }
    // Batch the terminal's scrollback with the next frame. Otherwise a
    // noisy build constantly erases its own footer between redraws.
    for (const line of parts) scrollback += job.prefix + clean(line) + "\n";
    if (!live || scrollback.length >= 65536) clear();
  }

  return {
    warn(message: string) {
      if (options.quiet) return;
      clear();
      out.write(`lowland build: ${message}\n`);
      draw();
    },
    onStep(step: Exec, key: string) {
      // A step from derive() wasn't in the plan.
      if (live && !parents.has(step)) parents.set(step, new Set());
      keys.set(step, key);
      if (!steps.has(key)) steps.set(key, step);
    },
    onProgress(event: BuildEvent) {
      if (options.quiet) return;
      const { key } = event;
      if (event.type === "log") return log(key, event.chunk);
      clear();
      const step = steps.get(key)!;
      const label = name(step);
      const prefix = live
        ? paint(palette[(jobs.size + finished.size) % palette.length]!, label.padEnd(width)) +
          paint(2, " │ ")
        : "[" + label + "] ";
      if (options.verbose && (event.type === "start" || event.cached))
        out.write(prefix + "key " + key + "\n");
      if (event.type === "start") {
        jobs.set(key, {
          prefix,
          start: performance.now(),
          decoder: new TextDecoder(),
          partial: "",
        });
        if (options.verbose) {
          const command = step.argv
            .join(" ")
            .split("\n")
            .map(clean)
            .join("\n" + prefix + "  ");
          out.write(prefix + "$ " + command + "\n");
        }
        if (live) timer ??= setInterval(draw, 200).unref();
        else out.write(prefix + "building\n");
      } else {
        log(key);
        clear();
        const tag = jobs.get(key)?.prefix ?? prefix;
        jobs.delete(key);
        finished.add(key);
        if (!jobs.size) {
          clearInterval(timer);
          timer = undefined;
        }
        const status = event.cached ? "cached" : "built in " + elapsed(event.ms);
        if (event.cached) hits++;
        if (!live || options.verbose) out.write(tag + status + "\n");
      }
      draw();
    },
    suspend() {
      for (const key of jobs.keys()) log(key);
      paused = true;
      clear();
      return () => {
        paused = false;
        draw();
      };
    },
    close(success = true) {
      clearInterval(timer);
      for (const key of jobs.keys()) log(key);
      clear();
      if (success && finished.size && live)
        out.write(
          `${finished.size - hits} built · ${hits} cached · ${elapsed(performance.now() - started)}\n`,
        );
      jobs.clear();
    },
  };
}
