// usage: node mac.ts <packages/lowland dir>
import { setTimeout as sleep } from "node:timers/promises";
const root = process.argv[2]!;
const { network_on } = await import(root + "/src/network/network.ts");
const { ethernetNetwork } = await import(root + "/src/machine/index.ts");
const { guestAgent } = await import(root + "/src/guest/index.ts");
const { boot_system } = await import(root + "/test/guest.ts");
const { collect } = await import(root + "/test/helpers.ts");
const boot = async (network: any) => {
  const agent = guestAgent(); const net = network.attach(agent);
  const { machine, guest } = await boot_system([net], agent);
  const sh = async (c: string) => new TextDecoder().decode((await guest.run(["sh", "-c", c + "; true"])).stdout).trim().replaceAll("\n", " | ");
  return { net, machine, guest, sh };
};
const make = () => network_on(ethernetNetwork(), { connectTcp() {}, resolveDns: async () => ["10.9.8.7"] });
const ask = (g: any) => g.net.connect({ port: 90, signal: AbortSignal.timeout(5000) })
  .then(async (c: any) => new TextDecoder().decode(await collect(c.readable)).trim()).catch((e: Error) => "ERR " + e.message);

{ // 1: B takes A's MAC and IP address. Who gets the host's connections to A?
  const network = make(); const a = await boot(network), b = await boot(network);
  await a.guest.exec(["tcpsvd", "0", "90", "echo", "victim"]);
  await b.guest.exec(["tcpsvd", "0", "90", "echo", "attacker"]);
  await sleep(500);
  console.log("host connects to A, before:", await ask(a));
  await b.sh(`ifconfig eth0 down; ifconfig eth0 hw ether 02:00:00:00:00:02; ifconfig eth0 ${a.net.address} netmask 255.255.255.0 up; ping -c 1 -W 1 192.0.2.1`);
  console.log("host connects to A, after: ", await ask(a));
  network.close(); a.machine.close(); b.machine.close();
}
{ // 4: a guest with a new MAC address
  const network = make(); const g = await boot(network);
  const probe = "ping -c 1 -W 2 192.0.2.1 | grep -o '[0-9]* packets received'; echo neighbour:; ip neigh show 192.0.2.1; echo dns:; timeout 8 nslookup -type=a x.test 192.0.2.1 2>&1 | tail -3";
  console.log("own MAC:", await g.sh(probe));
  await g.sh("ifconfig eth0 down; ifconfig eth0 hw ether 02:00:00:00:00:99; ifconfig eth0 192.0.2.2 netmask 255.255.255.0 up");
  console.log("new MAC:", await g.sh(probe));
  network.close(); g.machine.close();
}
process.exit(0);
