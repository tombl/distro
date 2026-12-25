async function scenario(lib, bytes, mode) {
  const agent = lib.guestAgent();
  const device = lib.blockDevice({ capacity: bytes.byteLength, read(o, t) { const s = bytes.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
  const t0 = performance.now();
  const machine = await lib.bootMachine({ cpus: 1, plugins: [agent, device] });
  const guest = await agent.init(machine);
  const boot = performance.now() - t0;
  const out = [];
  try {
    if (mode === "rss") { await new Promise((r) => setTimeout(r, 8000)); const m = process.memoryUsage(); return { boot, out, settled: m.rss / 2 ** 20, external: m.external / 2 ** 20, heap: m.heapTotal / 2 ** 20 }; }
    await guest.fs.mkdir("/system");
    await guest.mount("/dev/vda", "/system", { type: "erofs", flags: lib.MountFlags.RDONLY });
    await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
    await guest.enterRoot("/system");
    const run = async (argv) => { if (globalThis.process) console.error((performance.now() - t0).toFixed(0), argv.join(" ")); const p = await guest.exec(argv); const [st, o, e] = await Promise.all([p.status, new Response(p.stdout).text(), new Response(p.stderr).text()]); if (!st.success) throw new Error(argv.join(" ") + ": " + e + JSON.stringify(st)); return o.trim(); };
    const kernel = await run(["/bin/busybox", "uname", "-v"]);
    if (mode === "late") { for (let i = 0; i < 6; i++) out.push(...(await run(["/bin/bench", "timer"])).split("\n")); const trace = (await run(["/bin/busybox", "dmesg"])).split("\n").filter((l) => l.includes("LATE")); return { boot, kernel, out, answers: 0, trace }; }
    for (const m of mode === "short" ? ["micro", "timer"] : ["micro", "spawn", "timer"]) out.push(...(await run(["/bin/bench", m])).split("\n"));
    if (mode === "short") return { boot, kernel, out, answers: 0 };
    const answers = {};
    for (const [name, argv] of [["configure", ["/bin/busybox", "sh", "/bin/configure.sh"]], ["sqlite", ["/bin/busybox", "sh", "-c", "sqlite3 :memory: < /bin/test.sql"]], ["python", ["python3", "/bin/test.py"]]])
      for (let i = 0; i < 3; i++) { const t = performance.now(); const o = await run(argv); if (i) out.push(`${name} ${(performance.now() - t) * 1e6}`); if (answers[name] !== undefined && answers[name] !== o) throw new Error("answer changed"); answers[name] = o; }
    return { boot, kernel, out, answers };
  } finally { machine.close(); await machine.closed; }
}
