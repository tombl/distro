// Plays both parts: "make" creates objects and sends them on; "take" receives one, drops it and ends.
let bytes;
onmessage = async ({ data }) => {
  if (data.make) {
    const { kind, via, mb } = data;
    let thing;
    if (kind === "memory") { const m = new WebAssembly.Memory({ initial: mb * 16, maximum: mb * 16, shared: true }); new Uint8Array(m.buffer).fill(1); thing = m; }
    if (kind === "module") { thing = new WebAssembly.Module(data.bytes); }
    if (via === "page") postMessage({ thing });
    else { const c = new MessageChannel(); postMessage({ port: c.port1 }, [c.port1]); c.port2.postMessage({ thing }); }
    // The page ends this worker once the other one has the message.
  } else if (data.port) { data.port.onmessage = (e) => { postMessage(String(e.data.thing)); }; }
  else postMessage(String(data.thing));
};
