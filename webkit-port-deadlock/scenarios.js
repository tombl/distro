// Shared by the pages and Node. `api` holds the lowland modules, `rootfs` the image's bytes.
export function scenarios({ blockDevice, bootMachine, guestAgent, MountFlags }, rootfs) {
  async function boot(cpus = 4) {
    const agent = guestAgent();
    const disk = blockDevice({
      capacity: rootfs.byteLength,
      read(offset, target) {
        const source = rootfs.subarray(offset, offset + target.byteLength);
        target.set(source);
        return source.byteLength;
      },
    });
    const machine = await bootMachine({ cpus, plugins: [agent, disk] });
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/system");
    await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
    await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
    await guest.enterRoot("/system");
    return { guest, machine };
  }
  async function sh(guest, script) {
    const t = performance.now();
    const child = await guest.exec(["sh", "-c", script]);
    const [status, stdout, stderr] = await Promise.all([
      child.status, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    return { ms: performance.now() - t, code: status.code, stdout, stderr };
  }
  let open;
  return {
    async open(cpus) { open = await boot(cpus); },
    sh: (script) => sh(open.guest, script),
    async close() { open.machine.close(); await open.machine.closed; open = undefined; },
  };
}
