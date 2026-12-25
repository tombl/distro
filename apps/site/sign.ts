// SPDX-License-Identifier: MIT
// Signs a repository's index in place:
//
//   APK_SIGNING_KEY=<base64 of a PEM private key> node sign.ts INDEX
//
// apk runs in a machine with no network. The key is only ever in that
// machine's memory: it is no part of a build, so no store can keep it.
import { readFile, writeFile } from "node:fs/promises";
import { build, httpStore, overlayStore } from "lowland/build";
import { blockDevice, entropyDevice } from "lowland/devices";
import { guestAgent, MountFlags } from "lowland/guest";
import { bootMachine } from "lowland/machine";
import { diskStore } from "lowland/node";
import { apkTools, lib } from "lowland/pkgs";

/** Signs the index `Packages.adb` with a PEM private key. */
export async function sign_index(index: Uint8Array, key: string): Promise<Uint8Array> {
  const store = overlayStore(diskStore(), httpStore("https://cache.low.land/"));
  const system = await build(lib.apk.install([apkTools()]), { store });
  const agent = guestAgent();
  const disk = blockDevice(await system.disk());
  await using machine = await bootMachine({ cpus: 1, devices: [agent, entropyDevice(), disk] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs", data: "mode=1777" });
  await guest.enterRoot("/system");
  await guest.fs.writeTextFile("/tmp/key", key);
  await guest.fs.writeFile("/tmp/index", index);
  const { status, stderr } = await guest.run(
    ["apk", "--allow-untrusted", "--sign-key", "/tmp/key", "adbsign", "/tmp/index"],
    { cwd: "/tmp" },
  );
  if (!status.success) throw new Error(`apk adbsign failed\n${new TextDecoder().decode(stderr)}`);
  return await guest.fs.readFile("/tmp/index");
}

if (import.meta.main) {
  const [path, ...extra] = process.argv.slice(2);
  const key = process.env.APK_SIGNING_KEY;
  if (!path || extra.length || !key)
    throw new Error("usage: APK_SIGNING_KEY=<base64> node sign.ts INDEX");
  const pem = Buffer.from(key, "base64").toString();
  await writeFile(path, await sign_index(await readFile(path), pem));
}
