import { blockDevice, bootMachine } from "lowland/machine";
import { guestAgent, MountFlags } from "lowland/guest";
import { createNetwork, guestFetchHandler } from "lowland/network";
const say = (t) => { document.querySelector("#status").textContent = t; };
try {
  const image = new Uint8Array(await (await fetch("system.erofs")).arrayBuffer());
  const agent = guestAgent();
  const network = createNetwork({ connectTcp() { throw new Error("no way out"); }, resolveDns: async () => [] });
  const nic = network.attach(agent);
  const machine = await bootMachine({ cpus: 1, plugins: [agent, nic, blockDevice({
    capacity: image.length, read(offset, target) { const s = image.subarray(offset, offset + target.length); target.set(s); return s.length; } })] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.enterRoot("/system");
  await guest.exec(["httpd", "-f", "-p", "80", "-h", "/www"]);
  const handle = guestFetchHandler(nic, { port: 80 });
  for (let i = 0; ; i++) { try { await (await handle(new Request("http://guest/"))).text(); break; } catch (e) { if (i > 50) throw e; await new Promise((r) => setTimeout(r, 100)); } }
  await navigator.serviceWorker.register("sw.js");
  const { active } = await navigator.serviceWorker.ready;
  const { port1, port2 } = new MessageChannel();
  active.postMessage(null, [port2]);
  port1.onmessage = async ({ data, ports }) => {
    try {
      const r = await handle(new Request("http://guest" + data.path, { method: data.method }));
      ports[0].postMessage({ status: r.status, headers: [...r.headers], body: r.body }, [r.body]);
    } catch (error) { ports[0].postMessage({ error: String(error) }); }
  };
  if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
  const view = document.querySelector("#view"); view.onload = () => say("done: " + view.contentDocument.body.innerHTML); view.src = "/guest/";
} catch (error) { say("failed: " + error.stack); }
