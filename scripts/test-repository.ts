// A signed package repository for a test to install from.
import { generateKeyPairSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Artifact } from "lowland/build";
import { signIndex } from "./apk-sign.ts";
import { write } from "./build.ts";

/**
 * Writes `repository` to `packages` in `directory`, signed, and the public key
 * to `test.rsa.pub`. The private key stays there for the next run, because an
 * image that holds the repository is only built again when its index changes.
 */
export async function writeTestRepository(repository: Artifact, directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const read = (name: string) => readFile(`${directory}/${name}`, "utf8").catch(() => undefined);
  let privateKey = await read("test.key");
  if (!privateKey || !(await read("test.rsa.pub"))) {
    const pair = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    privateKey = pair.privateKey;
    await writeFile(`${directory}/test.key`, privateKey, { mode: 0o600 });
    await writeFile(`${directory}/test.rsa.pub`, pair.publicKey);
  }
  await write(repository, `${directory}/packages`);
  const index = `${directory}/packages/wasm32/Packages.adb`;
  await writeFile(index, await signIndex(await readFile(index), privateKey));
}
