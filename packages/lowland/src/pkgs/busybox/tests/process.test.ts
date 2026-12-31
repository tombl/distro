// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox } from "../../index.ts";

test("commands that start and supervise others", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, busybox(), options);
  // crond starts jobs in the user's home directory.
  await guest.fs.mkdir("/root");
  await guest.fs.mkdir("/etc", { recursive: true });
  await guest.fs.writeTextFile("/etc/passwd", "root:x:0:0:root:/root:/bin/sh\n");
  await guest.fs.writeTextFile("/etc/group", "root:x:0:\n");

  await t.test("a child inherits an open file", async () => {
    await guest.fs.writeTextFile("/tmp/inherited", "inherited-fd\n");
    assert.equal(await guest.sh("exec 9< inherited; echo $(cat /dev/fd/9)"), "inherited-fd\n");
  });

  await t.test("timeout stops a sleeping command on time", async () => {
    const start = performance.now();
    assert.equal(await guest.sh("busybox timeout 1 busybox sleep 30 || echo $?"), "143\n");
    const elapsed = performance.now() - start;
    assert.ok(elapsed >= 1000 && elapsed < 25_000, `${elapsed} ms`);
  });

  // Its watcher outlives a command that finishes early.
  await t.test("timeout lets go of its output when the command ends", async () => {
    const start = performance.now();
    assert.equal(await guest.sh("echo $(busybox timeout 30 busybox echo finished)"), "finished\n");
    assert.ok(performance.now() - start < 25_000);
  });

  await t.test("script records a command on a terminal", async () => {
    await guest.sh(`script -q -c 'printf "%s\\n" script-child' typescript < /dev/null`);
    assert.match(await guest.sh("cat typescript"), /script-child/);
  });

  await t.test("a daemon lets go of its caller's output", async () => {
    await guest.sh(`
      httpd -p 18081 -h /tmp > daemon.log 2>&1
      pid=$(pidof httpd)
      for fd in 1 2; do [ "$(readlink /proc/$pid/fd/$fd)" = /dev/null ]; done
      kill "$pid"
    `);
  });

  await t.test("start-stop-daemon starts and stops a process", async () => {
    await guest.sh(`
      start-stop-daemon -S -b -m -p daemon.pid -x /bin/sleep -- 30
      read -r pid < daemon.pid
      kill -0 "$pid"
      start-stop-daemon -K -p daemon.pid
    `);
  });

  await t.test("ifup and ifdown run an interface's commands", async () => {
    await guest.sh(
      "cd /etc; mkdir -p network; cd network; mkdir if-pre-up.d if-up.d if-down.d if-post-down.d; mkdir -p /var/run",
    );
    await guest.fs.writeTextFile(
      "/tmp/interfaces",
      "iface test inet manual\n  up echo up > /tmp/ifup\n  down echo down > /tmp/ifdown\n",
    );
    assert.equal(await guest.sh("ifup -i interfaces test; cat ifup"), "up\n");
    assert.equal(await guest.sh("ifdown -i interfaces test; cat ifdown"), "down\n");
  });

  await t.test("crond runs an installed crontab", async () => {
    await guest.sh(`
      mkdir crontabs
      mkfifo ready
      echo '@reboot echo cron-ran > /tmp/ready' > root.crontab
      crontab -c /tmp/crontabs root.crontab
      crontab -c /tmp/crontabs -l | grep -q '^@reboot '
    `);
    const crond = await guest.spawn(
      ["crond", "-f", "-c", "/tmp/crontabs", "-L", "/tmp/crond.log"],
      { stdio: ["null", "null", "null"] },
    );
    assert.equal(await guest.text(["cat", "ready"]), "cron-ran\n");
    crond.kill();
    await crond.status;
    await guest.sh("crontab -c /tmp/crontabs -r; [ ! -e crontabs/root ]");
  });
});
