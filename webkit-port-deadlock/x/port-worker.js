// "from" makes ports and gives them away; "to" receives them and drops them. Then both collect at once.
const collect = () => { for (let n = 0; n < 40; n++) for (let k = 0; k < 16; k++) new ArrayBuffer(4 * 2 ** 20).transfer(0); };
const wait = (go, round) => { while (Atomics.load(go, 0) < round) Atomics.wait(go, 0, Atomics.load(go, 0), 100); };
onmessage = ({ data, ports }) => {
  const { role, go, round, n } = data;
  if (role === "from") { const list = []; for (let i = 0; i < n; i++) list.push(new MessageChannel().port1); postMessage(round, list); }
  else { for (const p of ports) p.close(); Atomics.add(go, 1, 1); postMessage(round); }
  // Collect in a new task, so that nothing on this stack refers to a port.
  setTimeout(() => { if (role === "from") wait(go, round); else { Atomics.store(go, 0, round); Atomics.notify(go, 0); } collect(); postMessage("collected"); }, 0);
};
