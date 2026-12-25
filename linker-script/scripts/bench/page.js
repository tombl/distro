// Boots one variant with bench.cpio and resolves to its results. Used by Node and the browser.
export async function run(machine, initcpio, { cpus = 2, bootOnly = false } = {}) {
  const { bootMachine, bootConsole, entropyDevice } = machine;
  const out = {}; let text = "", m, boot;
  const t0 = performance.now(); let done;
  const finished = new Promise((r) => (done = r));
  const dec = new TextDecoder();
  const sink = new WritableStream({ write(b) {
    text += typeof b === "string" ? b : dec.decode(b);
    if (boot === undefined && text.includes("BENCH up")) { boot = performance.now() - t0; if (bootOnly) done(); }
    if (text.includes("BENCH done")) done();
  } });
  m = await bootMachine({ cpus, args: ["loglevel=8", "printk.devkmsg=on"], plugins: [bootConsole(sink), entropyDevice()], initcpio });
  const timer = setTimeout(done, 90000); await finished; clearTimeout(timer);
  for (const x of text.matchAll(/BENCH (\w+) ([\d.]+)/g)) (out[x[1]] ??= []).push(Number(x[2]));
  m.close(); await m.closed.catch(() => {});
  return { boot, out, tail: boot === undefined ? text.slice(-300) : "" };
}
