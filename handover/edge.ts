// usage: node edge.ts <packages/lowland dir>
import { setTimeout as sleep } from "node:timers/promises";
const root = process.argv[2]!;
const { network_on } = await import(root + "/src/network/network.ts");
const { ethernetNetwork } = await import(root + "/src/machine/index.ts");
const { guestAgent } = await import(root + "/src/guest/index.ts");
const { boot_system } = await import(root + "/test/guest.ts");
const { collect } = await import(root + "/test/helpers.ts");
let drop_arp = 0;
const lan = ethernetNetwork();
const lossy = { addPort: (r: any) => lan.addPort((f: Uint8Array) => { if (f[13] === 6 && f[12] === 8 && drop_arp > 0) { drop_arp--; return; } return r(f); }), close: () => lan.close() };
const targets: string[] = [];
const network = network_on(lossy, {
  async connectTcp(s: any) { targets.push(s.target.hostname + ":" + s.target.port); await s.readable.pipeTo(s.writable); },
  resolveDns: async (n: string) => n === "big.test" ? Array.from({ length: 200 }, (_, i) => `10.0.0.${i}`) : ["10.9.8.7"],
});
const timed = async (label: string, p: () => Promise<any>) => {
  const t = performance.now();
  const r = await p().then((v) => "ok " + (typeof v === "string" ? v : ""), (e) => "ERR " + e.message);
  console.log(label.padEnd(34), Math.round((performance.now() - t) / 100) / 10 + "s", r);
};
await timed("tcp to unattached", () => network.connect({ hostname: "192.0.2.77", port: 1 }));
const never = network.attach(guestAgent());
await timed("tcp abort before boot", () => never.connect({ port: 1, signal: AbortSignal.timeout(500) }));
const agent = guestAgent(); const a = network.attach(agent);
await timed("udp connect before boot", () => a.connect({ port: 7, transport: "udp" }));
const early = timed("tcp 6 s before boot", () => a.connect({ port: 9 }));
await sleep(6000);
drop_arp = 2;
const { machine, guest } = await boot_system([a], agent);
await early;
const sh = async (c: string) => new TextDecoder().decode((await guest.run(["sh", "-c", c])).stdout).trim().replaceAll("\n", " | ");
await guest.exec(["tcpsvd", "0", "90", "cat"]); await sleep(300);
await timed("tcp after boot", () => a.connect({ port: 90 }));
await timed("8 at once", () => Promise.all(Array.from({ length: 8 }, () => a.connect({ port: 90 }))));
console.log("ping gw       ", await sh("ping -c 3 -i 0.1 -W 1 192.0.2.1 | tail -2; ping -c 2 -i 0.1 -W 1 -s 65000 192.0.2.1 | grep packets"));
console.log("ping outside  ", await sh("ping -c 1 -W 1 198.51.100.1 | grep packets"));
console.log("ping broadcast", await sh("ping -c 1 -W 1 192.0.2.255 2>&1 | grep packets"));
console.log("dns           ", await sh("nslookup -type=a x.test 192.0.2.1 | tail -2; nslookup -type=a big.test 192.0.2.1 | grep -c 10.0.0"));
await timed("echo gw", () => sh("echo hi | nc 192.0.2.1 5555"));
await timed("echo outside", () => sh("echo hi | nc 198.51.100.1 80"));
await sh("ifconfig eth0 192.0.2.200; route add default gw 192.0.2.1");
await timed("echo, changed IP", () => sh("echo hi | timeout 3 nc 192.0.2.1 5556"));
await sh("ifconfig eth0 down; ifconfig eth0 hw ether 02:00:00:00:00:99; ifconfig eth0 192.0.2.2 up; route add default gw 192.0.2.1");
await timed("echo, changed MAC", () => sh("echo hi | timeout 3 nc 192.0.2.1 5557"));
console.log(targets.join(" "));
const pending = timed("pending when network closes", () => never.connect({ port: 1 }));
await sleep(200); network.close(); await pending;
machine.close(); await machine.closed;
const t = performance.now(); process.on("exit", () => console.log("idle until exit", Math.round(performance.now() - t), "ms"));
