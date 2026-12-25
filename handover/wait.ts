// How long does connect() wait? usage: node wait.ts <packages/lowland dir>
const root = process.argv[2]!;
const { network_on } = await import(root + "/src/network/network.ts");
const { ethernetNetwork } = await import(root + "/src/machine/index.ts");
const { guestAgent } = await import(root + "/src/guest/index.ts");
const { boot_system } = await import(root + "/test/guest.ts");
let arp_from = Infinity;
const lan = ethernetNetwork(); let ports = 0;
// Loses ARP until `arp_from`, and always loses TCP to the guest.
const lossy = { addPort: (r: any) => { const to_guest = ports++ > 0; return lan.addPort((f: Uint8Array) => {
  if (f[12] === 8 && f[13] === 6 && performance.now() < arp_from) return;
  if (to_guest && f[12] === 8 && f[13] === 0 && f[23] === 6) return;
  return r(f); }); }, close: () => lan.close() };
const network = network_on(lossy, { connectTcp() {}, resolveDns: async () => [] });
const never = network.attach(guestAgent());
const agent = guestAgent(); const net = network.attach(agent);
await boot_system([net], agent);
const timed = async (label: string, a: any) => { const t = performance.now();
  const r = await a.connect({ port: 90 }).then(() => "ok", (e: Error) => e.message);
  console.log(label.padEnd(44), ((performance.now() - t) / 1000).toFixed(1) + " s", r); };
arp_from = performance.now() + 28_500;
await Promise.all([timed("guest never up", never), timed("ARP answered after 28.5 s, SYN never", net)]);
process.exit(0);
