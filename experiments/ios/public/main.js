const query = new URLSearchParams(location.search);
const id = query.get("id"), lib = query.get("lib"), mode = query.get("mode");
const of = Number(query.get("of")), at = Number(query.get("at") ?? 1);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = (kind, text = "") => {
  document.getElementById("log").textContent += `${kind} ${at} ${text}\n`;
  return fetch("/report", { method: "POST", body: JSON.stringify({ id, at, kind, text }) }).catch(() => {});
};
const limit = (promise, what) => {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in 30 s: ${what}`)), 30_000)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
const { bootMachine, blockDevice } = await import(`/${lib}/dist/machine/index.js`);
const { guestAgent } = await import(`/${lib}/dist/guest/index.js`);
async function start() {
  const bytes = new Uint8Array(await (await fetch("/rootfs.erofs")).arrayBuffer());
  const root = blockDevice({
    capacity: bytes.byteLength,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
  const guest = guestAgent();
  const machine = await limit(bootMachine({ cpus: 4, plugins: [guest, root] }), "boot");
  return { machine, guest };
}
async function output(guest, argv) {
  const child = await limit(guest.exec(argv), argv.join(" "));
  const [status, stdout, stderr] = await limit(
    Promise.all([child.status, new Response(child.stdout).text(), new Response(child.stderr).text()]),
    argv.join(" "),
  );
  if (!status.success) throw new Error(`${argv.join(" ")}: ${stderr}`);
  return stdout;
}
async function work(guest) {
  await output(guest, ["uname", "-a"]);
  await output(guest, ["sh", "-c", "seq 1 20000 | wc -l"]);
  await output(guest, ["sh", "-c", "for i in 1 2 3 4; do /bin/true & done; wait"]);
}
/** Retries for up to 20 s, as a person would, and says how that went. */
async function attempt(close) {
  const from = performance.now();
  let first;
  for (;;) {
    let guest, machine;
    try {
      ({ guest, machine } = await start());
      await report("booted");
      await work(guest);
      if (close) {
        machine.close();
        await limit(machine.closed, "close");
      }
      return first ? `late ${((performance.now() - from) / 1000).toFixed(0)}s (${first})` : "ok";
    } catch (error) {
      first ??= String(error?.message ?? error).trim().replaceAll("\n", " / ").slice(0, 160);
      await report("error", first);
      machine?.close();
      if (performance.now() - from > 20_000) return `FAILED (${first})`;
    }
    await sleep(2000);
  }
}
await report("start", navigator.userAgent);
if (mode === "visit") {
  await report("result", await attempt(false));
  if (at < of) {
    query.set("at", at + 1);
    location.replace(`/?${query}`);
  } else await report("done");
} else {
  for (let i = 1; i <= of; i++) {
    await report("result", await attempt(true));
    await sleep(2000);
  }
  await report("done");
}
