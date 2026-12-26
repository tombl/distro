// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, dbus, lib, socat } from "../../index.ts";

const service = (name: string, command: string) => `[D-BUS Service]
Name=${name}
Exec=${command}
`;

const ask = (name: string) =>
  `dbus-send --print-reply --dest=${name} / org.example.Echo.Hello string:hi`;

test("dbus-daemon carries messages between programs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), dbus(), socat()), options);
  await guest.fs.mkdir("/etc", { recursive: true });
  await guest.fs.writeTextFile("/etc/passwd", "root:x:0:0:root:/root:/bin/sh\n");
  await guest.fs.writeTextFile("/etc/group", "root:x:0:\n");
  assert.match(
    await guest.text(["dbus-daemon", "--version"]),
    /^D-Bus Message Bus Daemon 1\.16\.6\n/,
  );
  const services = "/usr/share/dbus-1/services";
  await guest.fs.mkdir(services, { recursive: true });
  for (const [name, command] of [
    ["org.example.Echo", "/usr/bin/dbus-test-tool echo --name=org.example.Echo"],
    ["org.example.Quits", "/bin/sh -c 'exit 3'"],
    ["org.example.Missing", "/usr/bin/missing"],
  ] as const)
    await guest.fs.writeTextFile(`${services}/${name}.service`, service(name, command));

  await t.test("runs a program with a bus of its own", async () => {
    const names = await guest.sh(`dbus-run-session -- dbus-send --print-reply \
--dest=org.freedesktop.DBus / org.freedesktop.DBus.ListNames`);
    assert.match(names, /string "org\.freedesktop\.DBus"/);
    // It passes on how the program ended.
    const ended = await guest.run(["dbus-run-session", "--", "sh", "-c", "exit 5"]);
    assert.equal(ended.status.code, 5);
  });

  await t.test("starts the service that a message is for", async () => {
    assert.match(
      await guest.sh(`dbus-run-session -- ${ask("org.example.Echo")}`),
      /^method return /,
    );
    for (const [name, error] of [
      ["org.example.Quits", /Spawn\.ChildExited: .* exited with status 3/],
      ["org.example.Missing", /Spawn\.ExecFailed: .*No such file or directory/],
    ] as const)
      assert.match(await guest.sh(`! dbus-run-session -- ${ask(name)} 2>&1`), error);
  });

  await t.test("goes to the background, and is reached through a program", async () => {
    const [address, pid] = (
      await guest.sh("dbus-daemon --session --fork --print-address --print-pid")
    ).split("\n");
    assert.match(address!, /^unix:path=\/tmp\/dbus-/);
    const path = /path=([^,]*)/.exec(address!)![1];
    const through = `unixexec:path=socat,argv1=STDIO,argv2=UNIX-CONNECT%3a${path}`;
    for (const bus of [address, through])
      assert.match(
        await guest.sh(`DBUS_SESSION_BUS_ADDRESS='${bus}' ${ask("org.example.Echo")}`),
        /^method return /,
      );
    await guest.sh(`kill ${pid}; while [ -e /proc/${pid} ]; do sleep .1; done; ! [ -e ${path} ]`);
  });

  await t.test("runs the system bus", async () => {
    await guest.sh(`mkdir -p /run/dbus
dbus-uuidgen --ensure=/etc/machine-id
dbus-daemon --system
kill -0 "$(cat /run/dbus/dbus.pid)"
dbus-send --system --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.ListNames`);
  });
});
