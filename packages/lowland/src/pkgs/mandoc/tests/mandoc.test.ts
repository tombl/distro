// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, mandoc } from "../../index.ts";

const PAGE = `.Dd December 26, 2026
.Dt GREET 1
.Os
.Sh NAME
.Nm greet
.Nd say hello to someone
.Sh SYNOPSIS
.Nm
.Op Fl l Ar language
.Ar name
.Sh DESCRIPTION
.Nm
says hello.
`;

test("mandoc shows manual pages", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), mandoc()), options);
  await guest.fs.mkdir("/usr/local/share/man/man1", { recursive: true });
  await guest.fs.writeTextFile("/usr/local/share/man/man1/greet.1", PAGE);
  await guest.fs.writeTextFile("/tmp/greet.1", PAGE);
  await guest.sh("makewhatis /usr/local/share/man; makewhatis /usr/share/man");

  await t.test("formats them", async () => {
    // Bold text is each letter twice, with a backspace in between.
    const text = await guest.text(["man", "greet"]);
    assert.match(text.replaceAll(/.\x08/g, ""), /SYNOPSIS\n +greet \[-l language\] name\n/);
    assert.match(await guest.text(["mandoc", "-T", "html", "greet.1"]), /<h1 .*NAME/);
    assert.equal(await guest.sh("gzip greet.1; mandoc greet.1.gz | grep -c 'say hello'"), "1\n");
    await guest.sh("printf '.Dt\\n' >bad.1; ! mandoc -T lint bad.1 >&2");
  });

  await t.test("finds them by what they are about", async () => {
    assert.equal(await guest.text(["apropos", "hello"]), "greet(1) - say hello to someone\n");
    assert.match(await guest.text(["whatis", "mandoc"]), /^mandoc\(1\) - format manual pages\n/);
    // Without permission to write the database, it still compares.
    await guest.sh("makewhatis -n /usr/local/share/man");
    // A broken database doesn't hide what the others have.
    await guest.sh("mkdir broken; : >broken/mandoc.db");
    assert.match(
      await guest.sh("whatis -M /usr/share/man:/tmp/broken mandoc 2>errors"),
      /^mandoc\(1\) - format manual pages\n/,
    );
    assert.match(await guest.fs.readTextFile("/tmp/errors"), /File too short/);
  });

  await t.test("opens them in a pager", async () => {
    const child = await guest.spawn(["man", "mandoc"], { env: { TERM: "xterm" }, terminal: true });
    const screen = new Screen(child);
    await screen.expect(/mandoc.* format manual pages/);
    // The page's tags lead to where an option is described.
    await screen.type(":t lint\n");
    await screen.type("G");
    await screen.expect(/AUTHORS[^]*END/);
    await screen.type("q");
    assert.equal((await child.status).code, 0);
    await screen.ended;
  });
});
