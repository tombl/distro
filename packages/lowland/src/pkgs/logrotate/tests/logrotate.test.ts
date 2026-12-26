// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { logrotate } from "../../index.ts";

const CONFIG = `/tmp/logs/*.log {
  size 1
  rotate 1
  compress
  create 640 worker worker
  su worker worker
  mail someone@example.org
  sharedscripts
  postrotate
    echo "$(id -un) $1" >>/tmp/scripts
  endscript
}
`;

test("logrotate rotates logs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, logrotate(), options);
  await guest.sh(`mkdir -p /etc
printf 'root:x:0:0:root:/root:/bin/sh\\nworker:x:1000:1000::/:/bin/sh\\n' >/etc/passwd
printf 'root:x:0:\\nworker:x:1000:\\n' >/etc/group
mkdir logs
chown worker:worker logs`);
  await guest.fs.writeTextFile("/tmp/logrotate.conf", CONFIG, { mode: 0o644 });
  await guest.fs.writeTextFile(
    "/tmp/mail",
    '#!/bin/sh\n{ echo "$(id -un)" "$@"; cat; } >>/tmp/sent\n',
    { mode: 0o755 },
  );
  const rotate = (day: string) =>
    guest.sh(`echo ${day} >logs/app.log
chown worker:worker logs/app.log
logrotate --state /tmp/state --mail /tmp/mail logrotate.conf`);

  await rotate("monday");
  assert.equal(
    await guest.sh("ls logs; zcat logs/app.log.1.gz"),
    "app.log\napp.log.1.gz\nmonday\n",
  );
  assert.equal(await guest.sh("stat -c '%a %U %s' logs/app.log"), "640 worker 0\n");
  assert.equal(await guest.sh("stat -c %U logs/app.log.1.gz"), "worker\n");

  // The one that falls out is uncompressed and mailed.
  await rotate("tuesday");
  assert.equal(
    await guest.sh("ls logs; zcat logs/app.log.1.gz"),
    "app.log\napp.log.1.gz\ntuesday\n",
  );
  assert.match(
    await guest.fs.readTextFile("/tmp/sent"),
    /^root -s \/tmp\/logs\/app\.log\.[12]\.gz someone@example\.org\nmonday\n$/,
  );
  // Scripts don't run as the user that the logs belong to.
  assert.equal(await guest.fs.readTextFile("/tmp/scripts"), "root /tmp/logs/*.log\n".repeat(2));

  const broken = await guest.run(["logrotate", "--state", "/tmp/state", "/tmp/missing.conf"]);
  assert.notEqual(broken.status.code, 0);

  // The message quotes the file from the address to its end.
  await guest.fs.writeTextFile("/tmp/bad.conf", "mail a b", { mode: 0o644 });
  const bad = await guest.run(["logrotate", "--state", "/tmp/state", "/tmp/bad.conf"]);
  assert.equal(
    new TextDecoder().decode(bad.stderr),
    "error: /tmp/bad.conf:1 bad mail address  a b\n",
  );
});
