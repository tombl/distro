# makes upgrade-diag.mjs from upgrade-test.mjs: runs the syncs in the background and reports what is pending
s=open('.amp/in/orb-backup/upgrade-test.mjs').read()
init='''  await context.addInitScript(() => {
    const pending = (window.__pending = new Map()); let id = 0; window.__calls = 0; window.__slow = [];
    const wrap = (proto, name) => { const f = proto?.[name]; if (typeof f !== "function") return; proto[name] = function (...a) {
      const r = f.apply(this, a); if (!r?.then) return r; const k = ++id, t = performance.now(); window.__calls++;
      pending.set(k, `${proto.constructor.name}.${name}(${typeof a[0] === "string" ? a[0] : typeof a[0]}) on ${this.name ?? ""}`);
      const done = () => { const ms = performance.now() - t; if (ms > 500) window.__slow.push(`${pending.get(k)} ${ms | 0}ms`); pending.delete(k); }; r.then(done, done); return r; }; };
    for (const n of ["getDirectoryHandle", "getFileHandle", "removeEntry"]) wrap(FileSystemDirectoryHandle.prototype, n);
    for (const n of ["getFile", "createWritable"]) wrap(FileSystemFileHandle.prototype, n);
    for (const n of ["write", "truncate", "seek"]) wrap(FileSystemWritableFileStream.prototype, n);
    wrap(WritableStream.prototype, "close"); wrap(Blob.prototype, "arrayBuffer");
    const P = Worker.prototype.postMessage;
    window.__workers = []; const W = Worker; window.Worker = class extends W { constructor(u, o) { super(u, o); if (String(u).includes("opfs-disk")) { const w = { out: 0, in: 0, last: [] }; window.__workers.push(w);
      this.addEventListener("message", (e) => { w.in++; w.last.push(`< ${JSON.stringify(e.data, (k, v) => v instanceof WebAssembly.Memory || v instanceof SharedArrayBuffer ? "mem" : typeof v === "bigint" ? String(v) : ArrayBuffer.isView(v) ? "bytes" + v.length : v)?.slice(0, 200)}`); w.last = w.last.slice(-12); });
      this.postMessage = (...a) => { w.out++; w.last.push(`> ${JSON.stringify(a[0], (k, v) => v instanceof WebAssembly.Memory || v instanceof SharedArrayBuffer ? "mem" : typeof v === "bigint" ? String(v) : v)?.slice(0, 200)}`); w.last = w.last.slice(-12); return P.apply(this, a); }; } } };
  });
'''
s=s.replace("  page.on(\"pageerror\", (e) => { errors.push(String(e)); log(\"PAGE ERROR\", String(e)); });","  page.on(\"pageerror\", (e) => { errors.push(String(e)); });")
s=s.replace('log("DIALOG", d.message()); ','')
s=s.replace('  page.on("response", (r) => {','  context.on("response", (r) => { if (r.status() >= 400) log("BAD RESPONSE", r.status(), r.request().resourceType(), r.url(), "sw=" + r.fromServiceWorker()); });\n  page.on("console", (m) => { if (m.type() !== "debug") log("CONSOLE", m.type(), m.text().slice(0, 300)); });\n  page.on("response", (r) => {')
s=s.replace('  page = context.pages()[0]',init+'  page = context.pages()[0]')
a=s.index('  let hung = false;'); b=s.index('  log("3 file from main')
s=s[:a]+'''  const state = async (label) => log(label, JSON.stringify(await page.evaluate(() => ({ calls: window.__calls, pending: [...window.__pending.values()], slow: window.__slow, workers: window.__workers })), null, 1));
  await sh("(apk --allow-untrusted upgrade; echo apk-done $? $(cut -d' ' -f1 /proc/uptime)) > /tmp/apk.log 2>&1 & true");
  await sh("echo 1 > /proc/sys/kernel/sysrq; echo 8 > /proc/sys/kernel/printk");
  const probe = "for p in /proc/[0-9]*; do n=; st=; while read -r k v; do case $k in Name:) n=$v;; State:) st=$v;; esac; done < $p/status; case $st in S*|I*) ;; *) read -r w < $p/wchan; echo $p $n $st $w;; esac; done; while read -r l; do echo $l; done < /tmp/apk.log; while read -r k v; do case $k in Dirty:|Writeback:) echo $k $v;; esac; done < /proc/meminfo; while read -r k a b c d r; do case $k in cpu*) echo $k $a $c $d $r;; esac; done < /proc/stat";
  for (let i = 0; i < 5; i++) { await sleep(6000); let r; try { r = await sh(probe, 12_000); log(`probe ${i}: ${r.out.replaceAll("\\n", " | ")}`); } catch { log(`probe ${i} STUCK`); } await state("host"); if (!r) break; }
  for (const k of ["w", "l"]) { await type(`echo ${k} > /proc/sysrq-trigger`); await sleep(3000); }
  log("terminal:", (await text()).slice(-9000)); process.exit(0);
'''+s[b:]
open('.amp/in/orb-backup/upgrade-diag.mjs','w').write(s)
