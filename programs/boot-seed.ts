import { build, type Artifact, tree, union } from "lowland/build";
import { guestAgent, MountFlags } from "lowland/guest";
import { blockDevice, bootMachine } from "lowland/machine";
import type { MachinePluginInput } from "lowland/machine/plugin";
import { diskStore } from "lowland/node";
import * as pkgs from "lowland/pkgs";
export async function boot(software: Artifact = union(pkgs.lib.seeds.busybox, pkgs.filesystem()), plugins: MachinePluginInput[] = [], agent = guestAgent()) {
  const empty = tree({});
  const root = union(software, tree({ "/dev": empty, "/proc": empty, "/sys": empty, "/tmp": empty, "/mnt": empty }));
  const result = await build(root, { store: diskStore(), jobs: 1, onProgress: (e) => { if (e.type !== "log") console.error(new Date().toISOString().slice(11, 19), e.type, e.label, e.type === "done" ? (e.ms/1000).toFixed(1) + "s" : ""); } });
  const machine = await bootMachine({ cpus: 1, plugins: [blockDevice(await result.disk()), agent, ...plugins] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.enterRoot("/system");
  await guest.mount("tmpfs", "/tmp", { type: "tmpfs" });
  return { machine, guest };
}
