import { blockDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { guestAgent } from "lowland/guest";
import { rootImage } from "lowland/image";

const disk = blockDevice(await rootImage());
const agent = guestAgent();
export const machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
export const guest = await agent.init(machine);
