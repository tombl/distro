import { blockDevice, bootMachine, guestAgent, MountFlags } from "lowland";

export async function hello(image) {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [agent, blockDevice(image)] });
  try {
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/system");
    await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
    await guest.enterRoot("/system");
    return await guest.run(["hello"]);
  } finally {
    await machine[Symbol.asyncDispose]();
  }
}
