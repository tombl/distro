// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import type { System } from "../../../../test/pkgs/guest.ts";
import { exists, read, run, start, TESTS } from "./helpers.ts";

const script = (guest: System, path: string, body: string) =>
  guest.fs.writeTextFile(path, `#!/bin/sh\n${body}`, { mode: 0o755 });

const is_mounted = async (guest: System, path: string) =>
  (await run(guest, ["mountpoint", "-q", path])).status === 0;

test("mount and umount", async (t) => {
  const guest = await start(t);

  await t.test("a tmpfs", async () => {
    await guest.fs.mkdir("/mnt", { recursive: true });
    await guest.text(["mount", "-t", "tmpfs", "tmpfs", "/mnt"]);
    assert.ok(await is_mounted(guest, "/mnt"));
    assert.equal(await guest.text(["findmnt", "-n", "-o", "FSTYPE", "/mnt"]), "tmpfs\n");
    await guest.text(["umount", "/mnt"]);
    assert.equal(await is_mounted(guest, "/mnt"), false);
  });

  const show_ids = 'echo "uid=$(id -ru) euid=$(id -u)"';
  const show_call = `{ ${show_ids}; printf '%s\\n' "$@"; }`;

  await t.test("a helper runs as the user, and mount stays root", async () => {
    await script(guest, "/tmp/mount.credential", `${show_ids} >/tmp/helper-ids\n`);
    assert.equal(
      await guest.text([
        `${TESTS}/test_mount_context_mount`,
        "--helper-credentials",
        "/tmp/mount.credential",
      ]),
      "parent uid=1000 euid=0\n",
    );
    assert.equal(await read(guest, "/tmp/helper-ids"), "uid=1000 euid=1000\n");
  });

  await t.test("mount passes options to a helper, and returns its status", async () => {
    await script(guest, "/sbin/mount.test", `${show_call} >/tmp/mount-call\nexit 23\n`);
    const options = ["-s", "-f", "-n", "-v", "-o", "foo=bar"];
    const target = "/tmp/helper-target";
    const mount = await run(guest, ["mount", "-t", "test", ...options, "helper-source", target]);
    assert.equal(mount.status, 23);
    assert.deepEqual((await read(guest, "/tmp/mount-call")).trimEnd().split("\n"), [
      "uid=0 euid=0",
      "helper-source",
      target,
      "-s",
      "-f",
      "-n",
      "-v",
      "-o",
      "rw,foo=bar",
    ]);
  });

  await t.test("umount passes options to a helper, and returns its status", async () => {
    await script(guest, "/sbin/umount.tmpfs", `${show_call} >/tmp/umount-call\nexit 24\n`);
    const target = "/tmp/umount-target";
    await guest.fs.mkdir(target);
    await guest.text(["mount", "-i", "-t", "tmpfs", "tmpfs", target]);
    const options = ["-n", "-l", "-f", "-v", "-r"];
    assert.equal((await run(guest, ["umount", ...options, target])).status, 24);
    assert.deepEqual((await read(guest, "/tmp/umount-call")).trimEnd().split("\n"), [
      "uid=0 euid=0",
      target,
      ...options,
    ]);
    assert.ok(await is_mounted(guest, target));
    await guest.text(["umount", "-i", target]);
  });

  await t.test("mount -F runs helpers at the same time", { timeout: 10_000 }, async () => {
    // Neither ends before both have started.
    await script(
      guest,
      "/sbin/mount.test",
      `name=\${2##*/}
      echo "$name" >>/tmp/started
      until grep -q a /tmp/started && grep -q b /tmp/started; do sleep .05; done
      case "$FAIL" in *"$name"*) exit 1 ;; esac
      `,
    );
    await guest.sh("mkdir a b");
    await guest.fs.writeTextFile("/tmp/fstab", "one /tmp/a test\ntwo /tmp/b test\n");
    for (const [failing, status] of [
      ["", 0],
      // Some failed, and all failed.
      ["b", 64],
      ["ab", 32],
    ] as const) {
      const env = { FAIL: failing };
      const result = await run(guest, ["mount", "-a", "-F", "-T", "/tmp/fstab"], { env });
      assert.equal(result.status, status, `failing: ${failing}`);
      assert.equal(await guest.sh("sort started; rm started"), "a\nb\n");
    }
  });
});

const unshare = (command: string, ...options: string[]) => [
  "unshare",
  "-m",
  ...options,
  "sh",
  "-c",
  command,
];

test("mount namespaces", async (t) => {
  const guest = await start(t);

  await t.test("unshare keeps a mount from others", async () => {
    await guest.fs.mkdir("/tmp/own");
    await guest.text(unshare("mount -t tmpfs tmpfs /tmp/own && mountpoint -q /tmp/own"));
    assert.equal(await is_mounted(guest, "/tmp/own"), false);
  });

  await t.test("nsenter and lsns find another process's", { timeout: 10_000 }, async () => {
    await guest.fs.mkdir("/tmp/held");
    const holder = await guest.spawn(
      unshare("mount -t tmpfs tmpfs /tmp/held && echo mounted && exec sleep 60"),
    );
    await new Screen(holder).expect(/mounted/);
    const pid = String(holder.pid);
    await guest.text(["nsenter", "-t", pid, "-m", "mountpoint", "-q", "/tmp/held"]);
    assert.equal(await is_mounted(guest, "/tmp/held"), false);

    const { ino } = await guest.fs.stat(`/proc/${pid}/ns/mnt`);
    const listed = await guest.text(["lsns", "-t", "mnt", "-n", "-o", "NS,NPROCS,PID", "-p", pid]);
    assert.match(listed, new RegExp(`^ *${ino} +[1-9]\\d* +${pid}$`, "m"));
    await holder.close();
  });

  await t.test("unshare --fork returns its command's status", async () => {
    await guest.fs.mkdir("/tmp/forked");
    const command = "mount -t tmpfs tmpfs /tmp/forked || exit 90; exit 23";
    assert.equal((await run(guest, unshare(command, "--fork"))).status, 23);
    assert.equal(await is_mounted(guest, "/tmp/forked"), false);
  });

  await t.test("unshare passes on signals", { timeout: 10_000 }, async () => {
    const command = `trap 'echo TERM; exit 42' TERM; kill -TERM $PPID; while :; do sleep .1; done`;
    for (let round = 0; round < 3; round++)
      assert.deepEqual(await run(guest, unshare(command, "--forward-signals")), {
        out: "TERM\n",
        err: "",
        status: 42,
      });
  });

  await t.test("unshare --kill-child takes its command with it", { timeout: 10_000 }, async () => {
    const command = "trap 'echo TERM; exit' TERM; echo ready; while :; do sleep .1; done";
    const parent = await guest.spawn(unshare(command, "--kill-child=TERM"));
    const screen = new Screen(parent);
    await screen.expect(/ready/);
    await parent.kill("SIGKILL");
    assert.equal((await parent.status).signal, "SIGKILL");
    await screen.expect(/TERM/);
  });

  await t.test("a file can hold one", { timeout: 10_000 }, async () => {
    await guest.fs.mkdir("/tmp/view");
    await guest.fs.writeTextFile("/tmp/namespace", "");
    await guest.text([
      "unshare",
      "--mount=/tmp/namespace",
      "--fork",
      "sh",
      "-c",
      "mount -t tmpfs tmpfs /tmp/view && touch /tmp/view/inside",
    ]);
    await guest.text(["nsenter", "--mount=/tmp/namespace", "test", "-e", "/tmp/view/inside"]);
    assert.equal(await exists(guest, "/tmp/view/inside"), false);
    await guest.text(["umount", "/tmp/namespace"]);
  });
});
