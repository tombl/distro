// Runs in a page and in Node. `lib` is the package's URL, `bytes` the root image.
export async function machine(lib, bytes, cpus = 4) {
  const { bootMachine, blockDevice } = await import(`${lib}/dist/machine/index.js`);
  const { guestAgent, MountFlags } = await import(`${lib}/dist/guest/index.js`);
  const root = blockDevice({
    capacity: bytes.byteLength,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
  const agent = guestAgent();
  const machine = await bootMachine({ cpus, plugins: [agent, root] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
  await guest.enterRoot("/system");
  return { machine, guest };
}
const JOBS = {
  "40 programs, one by one": "i=0; while [ $i -lt 40 ]; do /bin/true; i=$((i+1)); done",
  "20 programs at once": "i=0; while [ $i -lt 20 ]; do /bin/true & i=$((i+1)); done; wait",
  "8 writers to one pipe": "(for j in 1 2 3 4 5 6 7 8; do (i=0; while [ $i -lt 2000 ]; do echo $i; i=$((i+1)); done) & done; wait) | cat > /dev/null",
  "8 writers to one directory": "mkdir -p /tmp/d; for j in 1 2 3 4 5 6 7 8; do (i=0; while [ $i -lt 400 ]; do : > /tmp/d/$j.$i; i=$((i+1)); done) & done; wait",
};
export async function bench(lib, bytes) {
  const { machine: m, guest } = await machine(lib, bytes);
  const run = async (script) => {
    const child = await guest.exec(["sh", "-c", script]);
    const [status, , err] = await Promise.all([child.status, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (!status.success) throw new Error(err || JSON.stringify(status));
  };
  const out = {};
  for (const [name, script] of Object.entries(JOBS)) {
    await run(script);
    const t = [];
    for (let i = 0; i < 5; i++) {
      const s = performance.now();
      await run(script);
      t.push(performance.now() - s);
      await new Promise((r) => setTimeout(r, 100));
    }
    out[name] = t.sort((a, b) => a - b)[2];
  }
  await guest.fs.mkdir("/tmp/sys");
  await guest.mount("sysfs", "/tmp/sys", { type: "sysfs" });
  let limited = false;
  for await (const { name } of guest.fs.readDir("/tmp/sys/firmware/devicetree/base/chosen")) if (name === "limit-sleep") limited = true;
  m.close();
  await m.closed;
  return { out, limited, agent: globalThis.navigator?.userAgent };
}
