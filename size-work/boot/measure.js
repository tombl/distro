// Milliseconds from bootMachine() to the first line /init prints, and to the kernel's first message.
export async function measure(lib, initcpio) {
  const { bootConsole, bootMachine, consoleDevice, entropyDevice } = lib;
  const decoder = new TextDecoder(); let text = "", first, done;
  const ready = new Promise((r) => { done = r; });
  const sink = () => new WritableStream({ write(c) { first ??= performance.now(); text += decoder.decode(c, { stream: true }); if (text.includes("BOOT-READY")) done(performance.now()); }, abort() {} });
  const t0 = performance.now();
  const machine = await bootMachine({ cpus: 1, initcpio, plugins: [bootConsole(sink()), consoleDevice(new ReadableStream(), sink()), entropyDevice()] });
  const t1 = await Promise.race([ready, new Promise((_, r) => setTimeout(() => r(new Error("no BOOT-READY: " + text.slice(-600))), 60000))]);
  machine.close(); await machine.closed.catch(() => {});
  return { ready: t1 - t0, first: first - t0, release: /Linux version (\S+)/.exec(text)?.[1] };
}
