// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { serve_https } from "../../../../test/pkgs/https.ts";
import { lib, openssl, wget } from "../../index.ts";

const DATA = Array.from({ length: 20000 }, (_, i) => `line ${i}\n`).join("");

test("wget downloads files and sites", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(wget(), openssl()), options);
  assert.match(await guest.text(["wget", "--version"]), /^GNU Wget 1\.25\.0 .*[^]*\+ssl\/openssl/);

  await guest.sh("ip link set lo up; mkdir -p www/sub");
  await guest.fs.writeTextFile("/tmp/www/data", DATA);
  await guest.fs.writeTextFile("/tmp/www/index.html", '<a href="sub/page.html">page</a>');
  await guest.fs.writeTextFile("/tmp/www/sub/page.html", '<a href="../data">data</a>');
  await guest.spawn(["httpd", "-f", "-p", "127.0.0.1:8080", "-h", "/tmp/www"]);
  await guest.listening(8080);
  const site = "http://127.0.0.1:8080";

  await t.test("saves a file, and continues one", async () => {
    await guest.sh(`wget -q ${site}/data
cmp data www/data
head -c 100000 www/data >data
wget -q -c ${site}/data
cmp data www/data
rm data`);
  });

  await t.test("follows links and makes them local", async () => {
    await guest.sh(`wget -q -r -k -nH -P mirror ${site}/
cmp mirror/data www/data
grep -q 'href="../data"' mirror/sub/page.html`);
  });

  await t.test("goes on in the background", async () => {
    const said = await guest.text(["wget", "-b", `${site}/data`]);
    const pid = said.match(/^Continuing in background, pid (\d+)\.\n/)?.[1];
    assert.ok(pid, said);
    assert.match(said, /Output will be written to .wget-log.\.\n$/);
    await guest.sh(`while kill -0 ${pid} 2>/dev/null; do usleep 10000; done
cmp data www/data
grep -q "saved" wget-log`);
  });

  await t.test("fails for what is missing", async () => {
    const { status } = await guest.run(["wget", "-q", `${site}/missing`]);
    assert.equal(status.code, 8);
  });

  await t.test("checks certificates", async () => {
    const server = await serve_https(guest, "/tmp/www", 8443);
    const argv = ["wget", "-q", "-O", "secure", "https://127.0.0.1:8443/data"];
    assert.equal((await guest.run(argv, { cwd: "/tmp" })).status.code, 5);
    await server.trust();
    await guest.text(argv);
    await guest.sh("cmp secure www/data");
  });
});
