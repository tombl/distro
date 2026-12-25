import assert from "node:assert/strict";
import test from "node:test";
import { guestAgent } from "../guest/index.ts";
import { blockDevice, bootMachine } from "../machine/index.ts";
import { rootImage } from "./index.ts";

test("starts a system that can install packages and be written to", async () => {
  const guest = guestAgent();
  await using _machine = await bootMachine({
    cpus: 1,
    plugins: [blockDevice(await rootImage()), guest],
  });
  const script = "apk info -e busybox apk-tools ca-certificates && echo new > /etc/file";
  const { status, stdout, stderr } = await guest.run(["sh", "-c", script]);
  const decoder = new TextDecoder();
  assert.equal(decoder.decode(stderr), "");
  assert.deepEqual(decoder.decode(stdout).trim().split("\n").sort(), [
    "apk-tools",
    "busybox",
    "ca-certificates",
  ]);
  assert.equal(status.success, true);
  assert.equal(await guest.fs.readTextFile("/etc/file"), "new\n");
});
