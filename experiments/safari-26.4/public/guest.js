// The checks that boot Linux, with the library in lib/ (or lib-off/, the same without the
// crash workaround, lib-495/, a later one that also has #495, or lib-495-locks/, that one with the lock-wait change,
// or lib-495-both/, that one with at most 1 GiB for the kernel too).
import { STATUS_PORT, decide, readStatus } from "./protocol.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Clears its timer, which would otherwise keep the result, such as a closed machine, for `ms`.
const limit = (promise, what, ms = 30_000) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s: ${what}`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
const bytes = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};
async function load(library) {
  const [machine, devices, guest] = await Promise.all(
    ["machine", "devices", "guest"].map((part) => import(`./${library}/dist/${part}/index.js`)),
  );
  return { ...machine, ...devices, ...guest };
}
const expect = (what, actual, expected) => {
  if (actual !== expected) throw new Error(`${what}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
};

async function start(cpus, library = "lib") {
  const { bootMachine, blockDevice, memoryStorage, guestAgent, MountFlags } = await load(library);
  const agent = guestAgent();
  const root = blockDevice(memoryStorage(await bytes("rootfs.erofs")), { serial: "root" });
  const machine = await limit(bootMachine({ cpus, devices: [root, agent] }), "boot");
  const guest = await limit(agent.init(machine), "agent");
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/disk/by-id/virtio-root", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  for (const path of ["/rw/upper", "/rw/work", "/system"]) await guest.fs.mkdir(path);
  await guest.mount("overlay", "/system", { type: "overlay", data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work" });
  await guest.enterRoot("/system");
  return { machine, guest };
}
async function output(guest, argv) {
  const child = await limit(guest.spawn(argv), argv.join(" "));
  const [status, stdout, stderr] = await limit(
    Promise.all([child.status, new Response(child.stdout).text(), new Response(child.stderr).text()]), argv.join(" "));
  if (!status.success) throw new Error(`${argv.join(" ")}: ${JSON.stringify(status)} ${stderr}`);
  return stdout;
}

/** Programs that the ordinary checks run at once. An iPhone's page has room for about 17. */
const FEW = 4;
const burst = (guest, count) => output(guest, ["sh", "-c", `for i in $(seq 1 ${count}); do /bin/true & done; wait`]);

async function work({ guest }) {
  if (!(await output(guest, ["uname", "-a"])).startsWith("Linux")) throw new Error("uname");
  await guest.fs.writeFile("/from-page", new TextEncoder().encode("from the page"));
  expect("cat", await output(guest, ["cat", "/from-page"]), "from the page");
  await output(guest, ["sh", "-c", "seq 1 20000 | wc -l > /from-guest"]);
  expect("read", new TextDecoder().decode(await guest.fs.readFile("/from-guest")).trim(), "20000");
  await burst(guest, FEW);
}
async function use(library) {
  const { machine, guest } = await start(4, library);
  try { await work({ guest }); } finally { await limit(machine.close(), "close"); }
}

/** Tries `once` until it works, for up to 20 s, and says how that went. */
async function attempt(once) {
  const from = performance.now();
  let first;
  for (;;) {
    try { await once(); return first ? `worked after ${((performance.now() - from) / 1000).toFixed(0)} s (${first})` : "ok"; } catch (error) {
      first ??= error.message.trim().replaceAll("\n", " / ").slice(0, 160);
      if (performance.now() - from > 20_000) return `FAILED (${first})`;
    }
    await sleep(2000);
  }
}
export const verdict = (what, outcomes) =>
  `${outcomes.every((o) => o === "ok") ? "PASS" : "FAIL"}: ${outcomes.filter((o) => o === "ok").length} of ${outcomes.length} ${what} worked at once${outcomes.map((o, i) => (o === "ok" ? "" : `; ${i + 1} ${o}`)).join("")}`;

/** What a visit does: boots a guest, runs programs and passes a file each way. Nothing closes the guest, the page just goes away. */
export const visit = (library) => attempt(async () => {
  const { machine, guest } = await start(4, library);
  try { await work({ guest }); } catch (error) { await limit(machine.close(), "close"); throw error; }
});

/** The same with 5 guests after each other in one page, each closed before the next. */
export async function reopen(library, progress) {
  const outcomes = [];
  while (outcomes.length < 5) {
    await progress(`guest ${outcomes.length + 1} of 5`);
    outcomes.push(await attempt(() => use(library)));
    await sleep(2000);
  }
  return verdict("guests", outcomes);
}

/** How many short programs can one new machine start at once, three times each? */
export async function parallel(progress) {
  const TRIES = 3;
  const { machine, guest } = await start(4);
  const passed = [];
  let first = "";
  for (const count of [4, 8, 12, 16, 20, 24, 32]) {
    let good = 0;
    for (let i = 0; i < TRIES; i++) {
      await progress(`${count} programs at once, ${i + 1} of ${TRIES}`);
      try { await burst(guest, count); good++; } catch (error) { first ||= `. First failure, at ${count}: ${error.message.trim().replaceAll("\n", " / ")}`; }
      await sleep(2000);
    }
    passed.push([count, good]);
  }
  await limit(machine.close(), "close");
  const text = `${passed.map(([count, good]) => `${count} at once ${good} of ${TRIES}`).join(", ")}${first}`;
  if (passed[0][1] < TRIES) throw new Error(text);
  return `PASS: ${text}`;
}

/**
 * The same 20 times in one page, 2 s apart: does the page get a closed machine's memory back? If one
 * fails, it is tried again every 2 s, to tell memory that comes back late from memory that is lost.
 */
export async function restart(library, progress) {
  const RUNS = 20, PATIENCE = 60_000;
  const late = [];
  for (let i = 1; i <= RUNS; i++) {
    await progress(`machine ${i} of ${RUNS}${late.length ? `, late: ${late.join("; ")}` : ""}`);
    let first, since;
    for (;;) {
      try { await use(library); break; } catch (error) {
        const text = error.message.trim().replaceAll("\n", " / ");
        if (!first) { first = text; since = performance.now(); }
        if (performance.now() - since > PATIENCE) throw new Error(`machine ${i} of ${RUNS} still fails after ${PATIENCE / 1000} s. First: ${first}. Last: ${text}${late.length ? `. Late before it: ${late.join("; ")}` : ""}`);
      }
      await progress(`machine ${i} of ${RUNS} failed (${first}), trying again${late.length ? `, late: ${late.join("; ")}` : ""}`);
      await sleep(2000);
    }
    if (first) late.push(`machine ${i} worked ${((performance.now() - since) / 1000).toFixed(0)} s after it first failed (${first})`);
    await sleep(2000);
  }
  if (late.length) throw new Error(`all ${RUNS} machines ran, but ${late.length} only after waiting: ${late.join("; ")}`);
  return `PASS: ${RUNS} machines, with ${FEW} programs at once`;
}

/** The library must run where the disposal symbols are missing, and must not define them. */
export async function disposal() {
  const before = [typeof Symbol.dispose, typeof Symbol.asyncDispose].join(", ");
  const { machine, guest } = await start(1);
  if (!(await output(guest, ["uname"])).startsWith("Linux")) throw new Error("uname");
  await limit(machine.close(), "close");
  expect("the symbols afterwards", [typeof Symbol.dispose, typeof Symbol.asyncDispose].join(", "), before);
  return before === "undefined, undefined" ? "PASS: this browser has neither symbol" : `PASS, BUT PROVES NOTHING: this browser has the symbols (${before})`;
}

/** Boots a guest test that grows its memory 3,000 times while its threads end. */
export async function growWhileThreadsEnd(library) {
  const { MachinePanicError, bootMachine, blockDevice, consoleDevice, memoryStorage, vsockDevice } = await load(library);
  let log = "", status;
  const decoder = new TextDecoder();
  const sink = () => new WritableStream({ write(chunk) { log += decoder.decode(Uint8Array.from(chunk), { stream: true }); } });
  const vsock = vsockDevice();
  vsock.listen(STATUS_PORT, async (connection) => {
    try {
      status = await readStatus((async function* () {
        for (;;) {
          const chunk = await connection.read();
          if (chunk.byteLength === 0) return;
          yield chunk;
        }
      })());
    } finally {
      connection.close();
    }
  });
  const input = new ReadableStream({ start(controller) { controller.close(); } });
  const machine = await limit(bootMachine({
    cpus: 4,
    devices: [blockDevice(memoryStorage(await bytes("grow-while-threads-end.erofs"))), consoleDevice(input, sink()), vsock],
    bootConsole: sink(),
    initramfs: [await bytes("boot.cpio")],
  }), "boot");
  const exit = await limit(machine.exited, "the guest test", 120_000);
  const stop = exit.reason === "poweroff" ? "poweroff" : exit.error instanceof MachinePanicError ? "panic" : { error: exit.error ?? exit.reason };
  const { outcome, reason } = decide(status, stop);
  if (outcome !== "pass") throw new Error(`${outcome}: ${reason}. ${/test failed.*/.exec(log)?.[0] ?? log.slice(-300)}`);
}

/** Starts programs until the page has no room for another, ends them all, and starts them again. */
export async function recover(progress, library = "lib") {
  const MOST = 400;
  const { machine, guest } = await start(4, library);
  let step = "";
  const counts = [];
  let full = "", worked = "";
  const fill = async () => {
    const all = [];
    while (all.length < MOST) {
      if (all.length % 20 === 0) await progress(`${step}, ${all.length} programs`);
      try { all.push(await limit(guest.spawn(["sleep", "1000"]), "spawn")); } catch (e) { full ||= String(e?.message ?? e); break; }
    }
    counts.push(all.length);
    return all;
  };
  const end = async (all) => {
    for (const child of all) await limit(child.kill("SIGKILL"), "kill");
    await limit(Promise.all(all.map((child) => child.status)), "exit");
  };
  const text = () => `${counts[0]} programs at once${full ? `, then: ${full}` : " (as many as it starts)"}. After ending them: ${counts.slice(1).join(", then ") || "nothing yet"}`;
  try {
    step = "starting programs";
    let all = await fill();
    for (const wait of [1000, 5000]) {
      step = "ending them"; await progress(step); await end(all);
      await sleep(wait);
      step = `starting programs again after ${wait / 1000} s`;
      all = await fill();
    }
    step = "ending them"; await progress(step); await end(all);
    // The memory comes back a little late, so this measures when a command works again.
    step = "a command afterwards";
    const ended = performance.now();
    for (;;) {
      try { await output(guest, ["uname"]); break; } catch (error) {
        if (performance.now() - ended > 20_000) throw error;
        await sleep(250);
      }
    }
    worked = `. A command worked ${((performance.now() - ended) / 1000).toFixed(1)} s after that`;
    step = "closing";
    await limit(machine.close(), "close");
  } catch (error) { throw new Error(`${step}: ${error?.message ?? error}. ${text()}`); }
  if (!counts.slice(1).some((n) => n > 0)) throw new Error(text());
  return `${full ? "PASS" : "PASS, BUT THE PAGE NEVER FILLED UP"}: ${text()}${worked}`;
}
