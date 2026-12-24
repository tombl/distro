// Runs every check by itself, each in a new process, and posts the results to the server.
// The state is in localStorage, so that a run goes on after the page crashes or is opened again.
import { disposal, growWhileThreadsEnd, parallel, recover, reopen, restart, verdict, visit } from "./guest.js";

const KEY = "lowland-safari-checks";
const query = new URLSearchParams(location.search);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const next = (worker) =>
  new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = (event) => reject(new Error(event.message || "a worker failed to load"));
  });

// For trying the page out: ?delay=60 makes the workers of check 10 end that many ms later.
if (query.has("delay")) sessionStorage.delay = query.get("delay");
// For trying the page out: ?hold=46 takes that many GiB of address space first, as if the browser had less.
if (query.has("hold")) sessionStorage.hold = query.get("hold");
const held = [];
async function hold() {
  const until = performance.now() + 8000;
  while (held.length < Number(sessionStorage.hold ?? 0) / 2 && performance.now() < until) {
    // The page before this one may still have its share. If it never gives it back, there is that much less.
    try { held.push(new SharedArrayBuffer(8, { maxByteLength: 2 ** 31 })); } catch { await sleep(200); }
  }
}
const run = query.get("run");
let state = JSON.parse(localStorage.getItem(KEY) ?? "null");
if (!state || (run && state.run !== run)) state = { run: run ?? "default", results: {}, running: null };
const save = () => localStorage.setItem(KEY, JSON.stringify(state));

let now = "";
function report() {
  const lines = [
    `Browser: ${navigator.userAgent}`,
    `${held.length ? `Held first: ${held.length * 2} GiB. ` : ""}Touch points: ${navigator.maxTouchPoints}, screen ${screen.width} by ${screen.height}, processors ${navigator.hardwareConcurrency}, isolated ${crossOriginIsolated}`,
    `Features: Symbol.asyncDispose ${typeof Symbol.asyncDispose}, file storage ${typeof navigator.storage?.getDirectory}, byte streams ${typeof ReadableByteStreamController}, multi-memory ${WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 5, 2, 0, 1, 0, 1]))}`,
    ...CHECKS.map(({ id, title }) => `${title}: ${state.results[id] ?? "not run"}`),
  ];
  return lines.join("\n");
}
async function post() {
  document.getElementById("now").textContent = now;
  document.getElementById("report").textContent = report();
  const done = CHECKS.every(({ id }) => state.results[id]);
  await fetch("results", { method: "POST", body: JSON.stringify({ done, now, report: report() }) }).catch(() => {});
}
const progress = (text) => {
  state.running.at = text;
  save();
  now = `${CHECKS.find(({ id }) => id === state.running.id).title}: ${text}`;
  return post();
};

/** Does a worker see memory that another worker has just added? WebKit bug 303387. */
async function fill() {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1024, shared: true });
  const filler = new Worker("filler.js");
  const ready = next(filler);
  filler.postMessage({ memory });
  await ready;
  const at = memory.grow(1) * 65536;
  const answer = next(filler);
  filler.postMessage({ at });
  const result = await answer;
  filler.terminate();
  return result === "ok" ? "PASS" : `FAIL: ${result}`;
}

/**
 * Workers end while another grows memories that they have instances of. WebKit bug 328088. The memories
 * reserve 8 GiB, half of what an iPhone's page has, so each run starts in a new process. How likely the
 * crash is depends on how many functions an instance has, so the workers differ in that.
 */
async function crash(run, runs) {
  const ROUNDS = 4, FUNCTIONS = [1, 150, 190, 230], MEMORIES = 4, PAGES = 32768, AFTER = 1500, delay = Number(sessionStorage.delay ?? 0);
  const grower = new Worker("grower.js");
  const memories = Array.from({ length: MEMORIES }, () => new WebAssembly.Memory({ initial: 2, maximum: PAGES, shared: true }));
  const outcome = { grows: 0, covered: [], ends: [] };
  for (let round = 1; round <= ROUNDS; round++) {
    await progress(`round ${run * ROUNDS + round} of ${runs * ROUNDS}`);
    const victims = FUNCTIONS.map(() => new Worker("victim.js"));
    await Promise.all(victims.map((victim, i) => {
      const ready = next(victim);
      victim.postMessage({ memories, delay, functions: FUNCTIONS[i], name: `victim-${round}-${i}` });
      return ready;
    }));
    Atomics.store(new Int32Array(memories[0].buffer, 0, 1), 0, 0);
    const grown = next(grower);
    grower.postMessage({ memories, victims: victims.length, after: AFTER, most: Math.floor((PAGES * MEMORIES) / ROUNDS) - MEMORIES });
    await Promise.all(victims.map(async (victim, i) => {
      const closed = next(victim);
      victim.postMessage("end");
      await closed;
      const t = performance.now();
      const stopped = navigator.locks.request(`victim-${round}-${i}`, () => performance.now() - t);
      outcome.ends.push(await Promise.race([stopped, sleep(5000).then(() => 5000)]));
    }));
    const result = await grown;
    outcome.grows += result.grows;
    outcome.covered.push(result.covered);
  }
  return outcome;
}
function noCrash(outcomes) {
  const covered = outcomes.flatMap((o) => o.covered), ends = outcomes.flatMap((o) => o.ends).sort((a, b) => a - b);
  const grows = outcomes.reduce((sum, o) => sum + o.grows, 0);
  return `NO CRASH in ${covered.length} rounds with ${grows} grows. The memories grew for at least ${Math.min(...covered).toFixed(0)} ms after the workers said they end; the workers stopped after ${ends[ends.length >> 1].toFixed(0)} ms (median), ${ends.at(-1).toFixed(0)} ms (slowest)`;
}

// The two that may crash the page come last. One with `runs` starts each run in a new process,
// or with `reload` in the same one, as when somebody loads the page again.
const CHECKS = [
  { id: "visit", title: "1a. One guest per page load, 10 loads, without #495", check: () => visit("lib"), runs: 10, reload: true, summary: (o) => verdict("loads", o) },
  { id: "visit495", title: "1b. One guest per page load, 10 loads, with #495", check: () => visit("lib-495"), runs: 10, reload: true, summary: (o) => verdict("loads", o) },
  { id: "reopen", title: "1c. Reopening 5 guests in one page, without #495", check: () => reopen("lib", progress) },
  { id: "reopen495", title: "1d. Reopening 5 guests in one page, with #495", check: () => reopen("lib-495", progress) },
  { id: "visitlocks", title: "1e. One guest per page load, 10 loads, with #495 and the lock-wait change", check: () => visit("lib-495-locks"), runs: 10, reload: true, summary: (o) => verdict("loads", o) },
  { id: "reopenlocks", title: "1f. Reopening 5 guests in one page, with #495 and the lock-wait change", check: () => reopen("lib-495-locks", progress) },
  { id: "visitboth", title: "1g. One guest per page load, 10 loads, with #495, the lock-wait change and at most 1 GiB for the kernel", check: () => visit("lib-495-both"), runs: 10, reload: true, summary: (o) => verdict("loads", o) },
  { id: "reopenboth", title: "1h. Reopening 5 guests in one page, with #495, the lock-wait change and at most 1 GiB for the kernel", check: () => reopen("lib-495-both", progress) },
  { id: "disposal", title: "2. Without Symbol.asyncDispose", check: disposal },
  { id: "fill", title: "3. memory.fill after a grow", check: fill },
  { id: "grow", title: "4. Grow while threads end, with the crash workaround", check: () => growWhileThreadsEnd("lib"), runs: 10 },
  { id: "parallel", title: "5. Short programs at once", check: () => parallel(progress) },
  { id: "recover", title: "6. Memory recovery on a full page, without #495", check: () => recover(progress) },
  { id: "recover495", title: "7. Memory recovery on a full page, with #495", check: () => recover(progress, "lib-495") },
  { id: "restart", title: "8. Opening and closing 20 guests, without #495", check: () => restart("lib", progress) },
  { id: "restart495", title: "9. Opening and closing 20 guests, with #495", check: () => restart("lib-495", progress) },
  { id: "restartlocks", title: "9a. Opening and closing 20 guests, with #495 and the lock-wait change", check: () => restart("lib-495-locks", progress) },
  { id: "restartwake", title: "9b. Opening and closing 20 guests, without #495, ending sleeping workers after close", check: () => restart("lib-wake", progress) },
  { id: "crash", title: "10. WebKit's crash, without Lowland", check: crash, runs: 10, summary: noCrash },
  { id: "growoff", title: "11. Grow while threads end, without the crash workaround", check: () => growWhileThreadsEnd("lib-off"), runs: 10 },
];

async function main() {
  if (!crossOriginIsolated) { now = "The page is not isolated. Open it on localhost, through serve.mjs."; return post(); }
  if (state.running && !state.running.fresh) {
    // The page went away in the middle of a check.
    state.results[state.running.id] = `PAGE CRASHED or was closed, at: ${state.running.at}`;
    state.running = null;
    save();
  }
  if (!state.running) {
    const only = query.get("only")?.split(",");
    if (only) { state.only = only; }
    for (const { id } of CHECKS) if (state.only && !state.only.includes(id)) state.results[id] ??= "skipped";
    const waiting = CHECKS.find(({ id }) => !state.results[id]);
    if (!waiting) { now = "Finished."; save(); return post(); }
    state.running = { id: waiting.id, at: "start", fresh: true };
    save();
    location.replace("fresh.html");
    return;
  }
  await hold();
  const { id, done = 0, outcomes = [] } = state.running;
  const { check, runs = 1, reload, summary } = CHECKS.find((c) => c.id === id);
  state.running.fresh = false;
  await progress(runs > 1 ? `run ${done + 1} of ${runs}` : "start");
  const LIMIT = 10 * 60_000;
  let result;
  try {
    result = await Promise.race([
      check(done, runs),
      sleep(LIMIT).then(() => { throw new Error(`no result in 10 minutes, at: ${state.running.at}`); }),
    ]);
    if (summary) outcomes.push(result);
    if (done + 1 < runs) {
      state.running = { id, at: `between runs ${done + 1} and ${done + 2}`, fresh: true, done: done + 1, outcomes };
      save();
      location.replace(reload ? "./" : "fresh.html");
      return;
    }
    if (summary) result = summary(outcomes);
    else if (runs > 1) result = `PASS: ${runs} of ${runs} runs`;
  } catch (error) {
    result = `FAIL: ${runs > 1 ? `run ${done + 1} of ${runs}: ` : ""}${error?.message ?? error}`;
  }
  state.results[id] = result;
  state.running = null;
  save();
  location.replace("./");
}
main();
