// A second attached port sends a RST for the first guest's connection. It must not end it.
const root = process.argv[2]!;
const { network_on } = await import(root + "/src/network/network.ts");
const { ethernetNetwork } = await import(root + "/src/machine/index.ts");
const { guestAgent } = await import(root + "/src/guest/index.ts");
const { boot_system } = await import(root + "/test/guest.ts");
const lan = ethernetNetwork(); let last: Uint8Array | undefined;
const tap = { addPort: (r: any) => lan.addPort((f: Uint8Array) => { if (f[5] === 1 && f[23] === 6 && f[13] === 0) last = f.slice(); return r(f); }), close: () => lan.close() };
const network = network_on(tap, { connectTcp() {}, resolveDns: async () => [] });
network.attach(guestAgent());
const agent = guestAgent(); const a = network.attach(agent);
const { machine, guest } = await boot_system([a], agent);
await guest.exec(["tcpsvd", "0", "90", "cat"]); await new Promise((r) => setTimeout(r, 300));
const c = await a.connect({ port: 90 }); const w = c.writable.getWriter(), r = c.readable.getReader();
await w.write(Uint8Array.of(1)); await r.read();
const evil = last!.slice(); evil[34 + 13] = 4;
const port = lan.addPort(() => {});
for (const mac of [2, 3]) {
  evil[11] = mac; await port.send(evil);
  console.log("RST from port", mac, await w.write(Uint8Array.of(2)).then(() => "connection lives", (e: Error) => "ended: " + e.message));
}
network.close(); machine.close();
