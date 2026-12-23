import { blockDevice, blobStorage } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { guestAgent } from "lowland/guest";

const disk = blockDevice(blobStorage(await (await fetch("/app.erofs")).blob()));
const agent = guestAgent();
export const machine = await bootMachine({ cpus: 1, devices: [agent, disk] });
export const guest = await agent.init(machine);
