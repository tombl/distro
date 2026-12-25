// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { libxml2, pkgconf, zlib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libxml2 passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libxml2-check",
      buildDeps: [zlib(), pkgconf()],
      build: `
        ./configure --disable-shared --without-python --without-modules --with-zlib
        make -j"$CORES" check >"$out/log" 2>&1 || { tail -n 200 "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /Total [1-9]/);
});

test("xmllint queries, formats and checks files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, libxml2(), options);
  const files = {
    "books.xml": '<books><book year="1997"><title>Größe</title></book><book year="two"/></books>',
    "books.xsd": `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
      <xs:element name="books"><xs:complexType><xs:sequence>
        <xs:element name="book" maxOccurs="unbounded"><xs:complexType>
          <xs:sequence><xs:element name="title" type="xs:string" minOccurs="0"/></xs:sequence>
          <xs:attribute name="year" type="xs:integer"/>
        </xs:complexType></xs:element>
      </xs:sequence></xs:complexType></xs:element>
    </xs:schema>`,
    "bad.xml": "<a><b></a>",
  };
  for (const [name, text] of Object.entries(files))
    await guest.fs.writeTextFile(`/tmp/${name}`, text);

  assert.equal(
    await guest.text(["xmllint", "--xpath", "string(//book[@year=1997]/title)", "books.xml"]),
    "Größe\n",
  );
  assert.equal(
    await guest.text(["xmllint", "--format", "--encode", "UTF-8", "books.xml"]),
    `<?xml version="1.0" encoding="UTF-8"?>
<books>
  <book year="1997">
    <title>Größe</title>
  </book>
  <book year="two"/>
</books>
`,
  );
  // The second year is not a number.
  const checked = await guest.run(["xmllint", "--noout", "--schema", "books.xsd", "books.xml"], {
    cwd: "/tmp",
  });
  assert.equal(checked.status.code, 3);
  assert.match(
    new TextDecoder().decode(checked.stderr),
    /'two' is not a valid value of the atomic type 'xs:integer'/,
  );
  const bad = await guest.run(["xmllint", "--noout", "bad.xml"], { cwd: "/tmp" });
  assert.equal(bad.status.code, 4);
});
