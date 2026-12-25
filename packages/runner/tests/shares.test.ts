import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { test_asset } from "../../../scripts/test-assets.ts";
import { spawn_runner } from "./runner.ts";

const root = await test_asset("runner-rootfs.erofs");

test("runner mounts writable and read-only host shares", async (t) => {
  const temporary = await mkdtemp(path.join(tmpdir(), "linux-runner-shares-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const writable = path.join(temporary, "writable");
  const readonly = path.join(temporary, "readonly");
  await Promise.all([mkdir(writable), mkdir(readonly)]);
  await writeFile(path.join(readonly, "host.txt"), "from host\n");

  const child = spawn_runner([
    "--cpus",
    "1",
    "--disk",
    root,
    "--share",
    `${writable}:/tmp/writable share`,
    "--share-ro",
    `${readonly}:/tmp/read only`,
  ]);
  let output = "";
  let sentCommands = false;
  const commands = `
printf 'from guest\\n' > '/tmp/writable share/guest.txt'
cat '/tmp/read only/host.txt'
if printf 'changed\\n' > '/tmp/read only/host.txt'; then
  printf '%s%s\\n' READ_ONLY_WRITE_ SUCCEEDED
else
  printf '%s%s\\n' READ_ONLY_ ENFORCED
fi
/sbin/poweroff -f
`;
  const consume = (chunk: Buffer) => {
    output += chunk.toString();
    if (!sentCommands && output.includes("~ #")) {
      sentCommands = true;
      child.stdin.end(commands);
    }
  };
  child.stdout.on("data", consume);
  child.stderr.on("data", consume);

  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    },
  );
  assert.deepEqual(result, { code: 0, signal: null }, output);
  assert.match(output, /from host/);
  assert.match(output, /(?:^|\r?\n)READ_ONLY_ENFORCED\r?(?:\n|$)/);
  assert.doesNotMatch(output, /(?:^|\r?\n)READ_ONLY_WRITE_SUCCEEDED\r?(?:\n|$)/);
  assert.equal(await readFile(path.join(writable, "guest.txt"), "utf8"), "from guest\n");
  assert.equal(await readFile(path.join(readonly, "host.txt"), "utf8"), "from host\n");
});
