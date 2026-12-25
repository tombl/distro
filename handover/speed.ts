const [, , root, label] = process.argv as string[];
const { network_on } = await import(root + "/src/network/network.ts");
const { ethernetNetwork } = await import(root + "/src/machine/index.ts");
const { guestAgent } = await import(root + "/src/guest/index.ts");
const { boot_system } = await import(root + "/test/guest.ts");
const MB = 12, bytes = MB * 1024 * 1024;
let took = 0;
const network = network_on(ethernetNetwork(), {
  async connectTcp(s: any) {
    let n = 0; const t = performance.now();
    for await (const c of s.readable) n += c.byteLength;
    if (n !== bytes) throw new Error("got " + n);
    took = performance.now() - t; await s.writable.close();
  }, resolveDns: async () => [],
});
const boot = async () => { const agent = guestAgent(); const net = network.attach(agent); return { net, ...(await boot_system([net], agent)) }; };
const a = await boot(), b = await boot();
for (const g of [a, b]) await g.guest.exec(["tcpsvd", "-c", "9", "0", "90", "sh", "-c", "cat > /dev/null; echo done"]);
await new Promise((r) => setTimeout(r, 500));
const rate = (ms: number) => MB / (ms / 1000);
const out: Record<string, number> = {};
for (const warm of [true, false]) {
  await a.guest.run(["sh", "-c", `head -c ${bytes} /dev/zero | nc 192.0.2.1 5555`]);
  out.g2h = rate(took);
  const c = await a.net.connect({ port: 90 }); const w = c.writable.getWriter(); const data = new Uint8Array(65536);
  let t = performance.now();
  for (let i = 0; i < bytes; i += data.byteLength) await w.write(data);
  await w.close(); await new Response(c.readable).text(); out.h2g = rate(performance.now() - t);
  t = performance.now();
  await a.guest.run(["sh", "-c", `head -c ${bytes} /dev/zero | nc ${b.net.address} 90`]); out.g2g = rate(performance.now() - t);
}
console.log(JSON.stringify({ label, ...out }));
network.close(); a.machine.close(); b.machine.close(); await Promise.all([a.machine.closed, b.machine.closed]); process.exit(0);
