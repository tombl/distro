// Workers a and b pass n ports back and forth through the page `hops` times, then both let go at the same moment.
const spin = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };
const collect = () => { for (let k = 0; k < 256; k++) new ArrayBuffer(4 * 2 ** 20).transfer(0); };
onmessage = ({ data, ports }) => {
  if (data.make) { const l = []; if (data.stay) { for (let i = 0; i < data.make; i++) { const c = new MessageChannel(); c.port1.onmessage = () => {}; c.port2.postMessage(0); } return postMessage("ports", []); } for (let i = 0; i < data.make; i++) { const c = new MessageChannel(); l.push(c.port1); c.port2.postMessage(0); } postMessage("ports", l); return; }
  if (data.pass) { postMessage("ports", [...ports]); return; }
  if (data.keep) { for (const p of ports) { p.onmessage = () => {}; p.close(); } postMessage("kept"); return; }
  const { go, mode, jitter } = data;
  setTimeout(() => { // a new task: nothing here refers to a port
    Atomics.add(go, 0, 1); while (Atomics.load(go, 0) < 2);
    spin(Math.random() * jitter);
    if (mode === "end") return self.close();
    collect(); postMessage("collected");
  }, 0);
};
