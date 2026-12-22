import { blockDevice, bootMachine, guestAgent, MountFlags } from "lowland";

export async function hello(image) {
  const agent = guestAgent();
  const disk = blockDevice(image, { serial: "system" });
  const machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
  try {
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/system");
    await guest.mount("/dev/disk/by-id/virtio-system", "/system", { type: "erofs", flags: MountFlags.RDONLY });
    await guest.enterRoot("/system");
    return await guest.run(["hello"]);
  } finally {
    await machine[Symbol.asyncDispose]();
  }
}
