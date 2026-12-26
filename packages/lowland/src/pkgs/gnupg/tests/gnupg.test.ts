// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { gnupg } from "../../index.ts";

const env = { GNUPGHOME: "/tmp/gnupg", TERM: "xterm" };
const loopback = "--batch --pinentry-mode loopback --passphrase sesame";

test("gpg keeps keys, and encrypts and signs with them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, gnupg(), options);
  const sh = (script: string) => guest.sh(`export GNUPGHOME=${env.GNUPGHOME}\n${script}`);
  assert.match(await sh("gpg --version"), /^gpg \(GnuPG\) 2\.4\.9\n/);
  await sh("mkdir -m 700 $GNUPGHOME; echo hello >plain");

  await t.test("makes a key, which its agent keeps", async () => {
    // gpg starts the agent, which goes to the background by itself.
    await sh(`gpg ${loopback} --quick-gen-key "Ada <ada@example.org>" default default never 2>&1`);
    assert.match(await sh("gpg --with-colons --list-secret-keys"), /^uid:u:.*:Ada <ada@/m);
    assert.match(await sh("gpg-connect-agent 'GETINFO version' /bye"), /^D 2\.4\.9\nOK\n$/);
  });

  await t.test("encrypts and decrypts", async () => {
    await sh("gpg --batch -r ada@example.org -e plain; ! grep -q hello plain.gpg");
    assert.equal(await sh(`gpg -q ${loopback} -d plain.gpg`), "hello\n");
    // gpgtar runs gpg, and passes the archive through it.
    await sh(`mkdir dir unpacked
cp plain dir/file
gpgtar --gpg-args "${loopback}" --symmetric -o dir.gpg dir
gpgtar --gpg-args "${loopback}" --decrypt --directory unpacked dir.gpg
cmp plain unpacked/dir/file`);
  });

  await t.test("signs and verifies", async () => {
    await sh(`gpg ${loopback} --clearsign plain; gpg --verify plain.asc`);
    await sh("sed s/hello/hullo/ plain.asc >forged.asc");
    const forged = await guest.run(["gpg", "--verify", "/tmp/forged.asc"], { env });
    assert.equal(forged.status.code, 1);
    assert.match(new TextDecoder().decode(forged.stderr), /BAD signature from "Ada/);
  });

  // The agent starts the pinentry from one of its threads.
  for (const [program, prompt] of [
    ["pinentry-tty", /Passphrase: $/],
    ["pinentry-curses", /Passphrase:[^]*<OK>/],
  ] as const)
    await t.test(`asks for the passphrase with ${program}`, async () => {
      await sh(`echo pinentry-program /usr/bin/${program} >$GNUPGHOME/gpg-agent.conf
gpgconf --kill gpg-agent`);
      const child = await guest.spawn(
        ["sh", "-c", "GPG_TTY=$(tty) gpg -q -d plain.gpg; echo status $?"],
        { cwd: "/tmp", env, terminal: true },
      );
      const screen = new Screen(child);
      await screen.expect(prompt);
      await screen.type("sesame\r");
      await screen.expect(/hello\r?\n[^]*status 0/);
      assert.doesNotMatch(screen.output, /sesame/);
      await screen.ended;
    });

  await t.test("runs a program with an agent of its own", async () => {
    await sh("gpgconf --kill gpg-agent");
    const pid = await sh(
      "gpg-agent --daemon sh -c 'sleep 1; gpg-connect-agent \"GETINFO pid\" /bye'",
    );
    assert.match(pid, /^D \d+\nOK\n$/);
  });
});
