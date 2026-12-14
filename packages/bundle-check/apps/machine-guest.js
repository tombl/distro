// A custom root with no reference to the bundled image.
import { bootMachine, entropyDevice } from "lowland/machine";
import { guestAgent } from "lowland/guest";

const guest = guestAgent({
  mounts: [{ path: "/", source: "/app.erofs", mode: "overlay" }],
});
export const machine = await bootMachine({ cpus: 1, plugins: [guest, entropyDevice()] });
