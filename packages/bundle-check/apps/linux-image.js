import { blockDevice, bootMachine, guestAgent } from "lowland";
import { rootImage } from "lowland/image";

const disk = blockDevice(await rootImage());
const agent = guestAgent();
export const machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
export const guest = await agent.init(machine);
