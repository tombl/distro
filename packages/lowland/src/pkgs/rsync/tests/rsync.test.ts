// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { rsync } from "../../index.ts";

// Without a chroot, the daemon would make the links it stores unusable.
const CONFIG = `use chroot = no
munge symlinks = no
reverse lookup = no
pid file = /tmp/rsyncd.pid
log file = /tmp/rsyncd.log
address = 127.0.0.1
port = 8730
uid = 0
gid = 0

[files]
path = /tmp/served
read only = no
auth users = someone
secrets file = /tmp/secrets
pre-xfer exec = echo "before $RSYNC_REQUEST" >>/tmp/hooks
post-xfer exec = echo "after $RSYNC_EXIT_STATUS" >>/tmp/hooks
`;

test("rsync copies what changed", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, rsync(), options);
  assert.match(await guest.text(["rsync", "--version"]), /^rsync +version 3\.5\.2 /);
  await guest.sh(`ip link set lo up
mkdir -p src/dir
seq 100000 >src/large
echo one >src/dir/one
ln -s dir/one src/link
chmod 600 src/dir/one`);

  await t.test("in the same machine", async () => {
    const list = "rsync -a --delete --itemize-changes src/ copy/";
    assert.match(await guest.sh(list), /^>f\+{9} large$/m);
    await guest.sh('diff -r src copy; test "$(stat -c %a copy/dir/one)" = 600');
    assert.equal(await guest.sh(list), "");
    await guest.sh("echo changed >>src/large; touch copy/extra");
    // It shows a "t" when a second has passed.
    assert.match(await guest.sh(list), /^\*deleting   extra\n>f\.s[.t]\.{6} large\n$/);
    await guest.sh("diff -r src copy");
  });

  await t.test("through a remote shell, sending only the difference", async () => {
    // It gets the host and then the command, as ssh would.
    await guest.fs.writeTextFile("/tmp/rsh", '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
    await guest.sh("sed -i 5000s/$/x/ src/large");
    const stats = await guest.sh("rsync -az --stats -e /tmp/rsh src/ host:/tmp/copy/");
    assert.match(stats, /^Matched data: [1-9][\d,]+ bytes$/m);
    await guest.sh("diff -r src copy; rm -rf copy; rsync -a -e /tmp/rsh host:/tmp/src/ copy/");
    await guest.sh("diff -r src copy");
  });

  await t.test("with a daemon, which runs its hooks", async () => {
    await guest.fs.writeTextFile("/tmp/rsyncd.conf", CONFIG);
    await guest.fs.writeTextFile("/tmp/secrets", "someone:secret\n", { mode: 0o600 });
    await guest.sh("mkdir served; echo secret >password; chmod 600 password");
    // It goes to the background by itself.
    await guest.text(["rsync", "--daemon", "--config=/tmp/rsyncd.conf"]);
    await guest.listening(8730);
    const url = "rsync://someone@127.0.0.1:8730/files/";
    await guest.sh(`rsync -a --password-file=password src/ ${url}
diff -r src served
rsync -a --password-file=password ${url} pulled/
diff -r src pulled`);
    // The daemon tells the client that it is done before the last hook runs.
    assert.equal(
      await guest.sh("until [ $(wc -l <hooks) = 4 ]; do usleep 10000; done; cat hooks"),
      "before files/\nafter 0\n".repeat(2),
    );
    const refused = await guest.run(["rsync", url], { env: { RSYNC_PASSWORD: "wrong" } });
    assert.equal(refused.status.code, 5);

    // More connections at once than do_fork() can keep track of.
    await guest.sh(`for i in $(seq 12); do
  rsync -a --password-file=password ${url} many$i/ & pids="$pids $!"
done
for pid in $pids; do wait $pid; done
for i in $(seq 12); do diff -r src many$i; done`);
    await guest.sh("kill $(cat rsyncd.pid); while [ -e rsyncd.pid ]; do usleep 10000; done");
  });

  await t.test("fails when the other side does", async () => {
    const { status } = await guest.run(["rsync", "-a", "/tmp/missing/", "/tmp/copy/"]);
    assert.equal(status.code, 23);
  });
});
