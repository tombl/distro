// Runs in a page or in Node. `lib` holds the lowland modules, `bytes` the root disk.
async function scenario(lib, bytes, mode, wait) {
  const agent = lib.guestAgent();
  const device = lib.blockDevice({ capacity: bytes.byteLength, read(o, t) { const s = bytes.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
  const machine = await lib.bootMachine({ cpus: 1, plugins: [agent, device] });
  const sh = async (c) => { const p = await agent.exec(["sh", "-c", c]); const [st, out, err] = await Promise.all([p.status, new Response(p.stdout).text(), new Response(p.stderr).text()]); if (!st.success) throw new Error(err); return out.trim(); };
  try {
    if (mode === "fork") {
      const time = async (n, c) => { const a = []; for (let i = 0; i < 4; i++) { const t = performance.now(); await sh(`i=0; while [ $i -lt ${n} ]; do ${c}; i=$((i+1)); done`); a.push((performance.now() - t) / n); } return a.slice(1).sort((x, y) => x - y)[1]; };
      return { subshell: await time(100, "(:)"), "command": await time(40, "x=$(/bin/busybox true)"), pipeline: await time(30, "echo a | cat >/dev/null") };
    }
    if (mode === "mem") {
      const rss = () => { globalThis.gc?.(); return process.memoryUsage().rss / 2 ** 20; };
      await sh("(:); (:)"); await new Promise((r) => setTimeout(r, 1500)); const before = rss();
      const p = await agent.exec(["sh", "-c", "mkfifo /tmp/p; i=0; while [ $i -lt 20 ]; do (: < /tmp/p) & i=$((i+1)); done; while :; do read -t 1 y; done"]);
      await new Promise((r) => setTimeout(r, 4000)); const after = rss(); if (Number(await sh("ps | grep -c '[w]hile'")) < 20) throw new Error("forks ended");
      return { "20 forks": after - before };
    }
    if (mode === "time") {
      const t = async (c) => (await sh(`{ time ${c} ; } 2>&1 | grep -E "real|user|sys" | tr -s "\\n\\t " " "`));
      return { compute: await t("awk 'BEGIN{for(i=0;i<20000000;i++)x+=i}'"), syscalls: await t("dd if=/dev/zero of=/dev/null bs=1 count=3000000") };
    }
    if (mode === "work") {
      const time = async (c) => { const a = []; for (let i = 0; i < 4; i++) { const t = performance.now(); await sh(c); a.push(performance.now() - t); } return a.slice(1).sort((x, y) => x - y)[1]; };
      return { exec: await time("i=0; while [ $i -lt 60 ]; do /bin/busybox true; i=$((i+1)); done"), pipes: await time("seq 300000 | sort -rn | md5sum"), files: await time("i=0; while [ $i -lt 5000 ]; do echo $i > /tmp/f; i=$((i+1)); done") };
    }
    if (mode === "perf") {
      const N = 400000, r = [];
      for (let i = 0; i < 7; i++) { const t = performance.now(); await sh(`dd if=/dev/zero of=/dev/null bs=1 count=${N} 2>/dev/null`); r.push((performance.now() - t) * 1e6 / N / 2); }
      return r.slice(1);
    }
    // One process that started before the sleep and starts no other, so no new worker brings a new origin.
    const p = await agent.exec(["sh", "-c", "while :; do read -t 1 x; echo $EPOCHSECONDS; done"], { stdin: "piped" });
    const lags = [], reader = p.stdout.pipeThrough(new TextDecoderStream()).getReader();
    for (let i = 0; i < 11; i++) {
      if (i === 5) { await wait(); lags.push("sleep"); }
      const { value, done } = await reader.read(); if (done) throw new Error("ended");
      lags.push(Math.round(Number(value.trim().split("\n").at(-1)) - Date.now() / 1000));
    }
    return lags;
  } finally { machine.close(); await machine.closed; }
}
// linux#91's case: programs start on CPU 1 while CPU 0 computes.
async function idle_cpu(lib, bytes) {
  const agent = lib.guestAgent();
  const device = lib.blockDevice({ capacity: bytes.byteLength, read(o, t) { const s = bytes.subarray(o, o + t.byteLength); t.set(s); return s.byteLength; } });
  const machine = await lib.bootMachine({ cpus: 2, plugins: [agent, device] });
  const p = await agent.exec(["sh", "-c", `taskset -c 0 awk 'BEGIN{for(i=0;i<16000000;i++)x+=i}' & b=$!; sleep 1; { time taskset -c 1 sh -c 'i=0; while [ $i -lt 20 ]; do busybox true; i=$((i+1)); done'; } 2>&1 | grep real; kill -0 $b && echo "still computing"; kill $b`]);
  const out = await new Response(p.stdout).text(); machine.close(); await machine.closed; return out.trim().replace(/\s+/g, " ");
}
