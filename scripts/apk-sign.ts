// SPDX-License-Identifier: MIT
// Signs a repository's index in place:
//
//   APK_SIGNING_KEY=<base64 of a PEM private key> node scripts/apk-sign.ts INDEX
//
// apk runs in a machine with no network. The key is only ever in that
// machine's memory: it is no part of a build, so no store can keep it.
import { readFile, writeFile } from "node:fs/promises";
import { blockDevice, entropyDevice } from "../packages/lowland/src/devices/index.ts";
import { guestAgent, MountFlags } from "../packages/lowland/src/guest/index.ts";
import { bootMachine } from "../packages/lowland/src/machine/index.ts";
import * as pkgs from "../packages/lowland/src/pkgs/index.ts";
import { build } from "./build.ts";

/** Signs the index `Packages.adb` with a PEM private key. */
export async function sign_index(index: Uint8Array, key: string): Promise<Uint8Array> {
  const system = await build(pkgs.lib.apk.install([pkgs.apkTools()]));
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
    throw new Error("usage: APK_SIGNING_KEY=<base64> node scripts/apk-sign.ts INDEX");
  const pem = Buffer.from(key, "base64").toString();
  await writeFile(path, await sign_index(await readFile(path), pem));
}
