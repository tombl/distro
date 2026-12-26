// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, select, tree } from "../../../build/index.ts";
import { busybox, lib, libmaxminddb } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

const cities = select(lib.source(pin), "/t/maxmind-db/test-data/GeoLite2-City-Test.mmdb");

test("mmdblookup finds where an address is", async (t) => {
  const { options } = await fixture(t);
  const root = tree({ "/": lib.install(busybox(), libmaxminddb()), "/cities.mmdb": cities });
  const guest = await boot(t, root, options);
  const decoder = new TextDecoder();
  const look_up = async (file: string, ip: string, ...path: string[]) => {
    const argv = ["mmdblookup", "--file", file, "--ip", ip, ...path];
    const { status, stdout, stderr } = await guest.run(argv);
    return {
      code: status.code,
      output: decoder.decode(stdout).trim(),
      errors: decoder.decode(stderr),
    };
  };

  for (const ip of ["81.2.69.160", "::ffff:81.2.69.160"]) {
    const { code, output } = await look_up("/cities.mmdb", ip, "city", "names", "en");
    assert.equal(code, 0);
    assert.equal(output, '"London" <utf8_string>');
  }
  const tokyo = await look_up("/cities.mmdb", "2001:218::1", "location", "time_zone");
  assert.equal(tokyo.output, '"Asia/Tokyo" <utf8_string>');

  const unknown = await look_up("/cities.mmdb", "127.0.0.1");
  assert.equal(unknown.code, 6);
  assert.match(unknown.errors, /Could not find an entry for this IP address/);

  await guest.sh("head -c 1000 /cities.mmdb >/tmp/short.mmdb");
  for (const file of ["/tmp/short.mmdb", "/tmp/missing.mmdb"]) {
    const { code, errors } = await look_up(file, "81.2.69.160");
    assert.equal(code, 2);
    assert.match(errors, /Can't open/);
  }
});

test("a program looks up addresses from several threads", async (t) => {
  const { options } = await fixture(t);
  const country = exec({
    label: "libmaxminddb-link",
    root: merge(
      lib.seed,
      libmaxminddb().dev,
      tree({ "/country.c": host(new URL("./country.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/country.c", "-lmaxminddb"],
  });
  const guest = await boot(t, tree({ "/country": country, "/cities.mmdb": cities }), options);
  assert.equal(await guest.text(["/country", "/cities.mmdb"]), "GB SE CN US\n");
});
