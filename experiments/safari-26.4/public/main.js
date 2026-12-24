// Runs every check by itself, each in a new process, and posts the results to the server.
// The state is in localStorage, so that a run goes on after the page crashes or is opened again.
import { boot, disposal, growWhileThreadsEnd, recover, restart } from "./guest.js";

const KEY = "lowland-safari-checks";
const query = new URLSearchParams(location.search);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const next = (worker) =>
  new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = (event) => reject(new Error(event.message || "a worker failed to load"));
  });

// For trying the page out: ?delay=60 makes the workers of check 8 end that many ms later.
if (query.has("delay")) sessionStorage.delay = query.get("delay");
const run = query.get("run");
let state = JSON.parse(localStorage.getItem(KEY) ?? "null");
if (!state || (run && state.run !== run)) state = { run: run ?? "default", results: {}, running: null };
const save = () => localStorage.setItem(KEY, JSON.stringify(state));

let now = "";
function report() {
  const lines = [
    `Browser: ${navigator.userAgent}`,
    `Touch points: ${navigator.maxTouchPoints}, screen ${screen.width} by ${screen.height}, processors ${navigator.hardwareConcurrency}, isolated ${crossOriginIsolated}`,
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

/** Workers end while another grows memories that they have instances of. WebKit bug 328088. */
async function crash() {
  const ROUNDS = 40, VICTIMS = 4, MEMORIES = 4, AFTER = 1500, delay = Number(sessionStorage.delay ?? 0);
  const grower = new Worker("grower.js");
  const ends = [], covered = [];
  let grows = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    await progress(`round ${round} of ${ROUNDS}`);
    const memories = Array.from({ length: MEMORIES }, () => new WebAssembly.Memory({ initial: 2, maximum: 8192, shared: true }));
    const victims = Array.from({ length: VICTIMS }, () => new Worker("victim.js"));
    await Promise.all(victims.map((victim, i) => {
      const ready = next(victim);
      victim.postMessage({ memories, delay, name: `victim-${round}-${i}` });
      return ready;
    }));
    const grown = next(grower);
    grower.postMessage({ memories, victims: VICTIMS, after: AFTER });
    await Promise.all(victims.map(async (victim, i) => {
      const closed = next(victim);
      victim.postMessage("end");
      await closed;
      const t = performance.now();
      const stopped = navigator.locks.request(`victim-${round}-${i}`, () => performance.now() - t);
      ends.push(await Promise.race([stopped, sleep(5000).then(() => 5000)]));
    }));
    const result = await grown;
    grows += result.grows;
    covered.push(result.covered);
  }
  ends.sort((a, b) => a - b);
  return `NO CRASH in ${ROUNDS} rounds with ${grows} grows. The memories grew for at least ${Math.min(...covered).toFixed(0)} ms after the workers said they end; the workers stopped after ${ends[ends.length >> 1].toFixed(0)} ms (median), ${ends.at(-1).toFixed(0)} ms (slowest)`;
}

// The two that may crash the page come last. One with `runs` starts each run in a new process.
const CHECKS = [
  { id: "guest", title: "1. Linux guest", check: () => boot(progress) },
  { id: "disposal", title: "2. Without Symbol.asyncDispose", check: disposal },
  { id: "fill", title: "3. memory.fill after a grow", check: fill },
  { id: "grow", title: "4. Grow while threads end, with the crash workaround", check: () => growWhileThreadsEnd("lib"), runs: 10 },
  { id: "recover", title: "5. Memory recovery on a full page", check: () => recover(progress) },
  { id: "recover495", title: "5b. Memory recovery on a full page, with #495", check: () => recover(progress, "lib-495") },
  { id: "restart", title: "6. Opening and closing 20 guests, without #495", check: () => restart("lib", progress) },
  { id: "restart495", title: "7. Opening and closing 20 guests, with #495", check: () => restart("lib-495", progress) },
  { id: "crash", title: "8. WebKit's crash, without Lowland", check: crash },
  { id: "growoff", title: "9. Grow while threads end, without the crash workaround", check: () => growWhileThreadsEnd("lib-off"), runs: 10 },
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
  const { id, done = 0 } = state.running;
  const { check, runs = 1 } = CHECKS.find((c) => c.id === id);
  state.running.fresh = false;
  await progress(runs > 1 ? `run ${done + 1} of ${runs}` : "start");
  const LIMIT = 10 * 60_000;
  let result;
  try {
    result = await Promise.race([
      check(),
      sleep(LIMIT).then(() => { throw new Error(`no result in 10 minutes, at: ${state.running.at}`); }),
    ]);
    if (done + 1 < runs) {
      state.running = { id, at: "between runs", fresh: true, done: done + 1 };
      save();
      location.replace("fresh.html");
      return;
    }
    if (runs > 1) result = `PASS: ${runs} of ${runs} runs`;
  } catch (error) {
    result = `FAIL: ${runs > 1 ? `run ${done + 1} of ${runs}: ` : ""}${error?.message ?? error}`;
  }
  state.results[id] = result;
  state.running = null;
  save();
  location.replace("./");
}
main();
