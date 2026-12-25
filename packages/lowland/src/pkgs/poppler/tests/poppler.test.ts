// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { tree } from "../../../build/index.ts";
import { freetype, lib, libjpegTurbo, pkgconf, poppler } from "../../index.ts";
import { configure, src } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

/** Upstream's sample files. */
const samples = lib.source({
  version: "2026-12-14",
  url: "https://gitlab.freedesktop.org/poppler/test/-/archive/fd13d2afe11c99cbdc2a87577538446160cdaa07/test-fd13d2afe11c99cbdc2a87577538446160cdaa07.tar.gz",
  integrity: "sha256-C3O55PsB2pyr547Xg7XfjOKNF0tEuVKIq9Vu2ukF8GE=",
});

test("poppler reads, draws, splits and joins PDF files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, poppler(), options);
  await guest.fs.writeFile(
    "/tmp/in.pdf",
    await readFile(new URL("./document.pdf", import.meta.url)),
  );

  await t.test("describes the document", async () => {
    const info = await guest.text(["pdfinfo", "in.pdf"]);
    assert.match(info, /^Title: +Two pages$/m);
    assert.match(info, /^Pages: +2$/m);
    assert.match(info, /^Page size: +200 x 200 pts$/m);
    assert.match(await guest.text(["pdffonts", "in.pdf"]), /Libertinus.* yes yes yes /);
  });

  await t.test("extracts text, links and images", async () => {
    assert.equal(await guest.text(["pdftotext", "in.pdf", "-"]), "Größe one\n\n\fPage two\n\n\f");
    await guest.text(["pdftohtml", "-q", "-s", "-noframes", "in.pdf", "out.html"]);
    assert.match(await guest.fs.readTextFile("/tmp/out.html"), /href="https:\/\/low\.land\/"/);
    await guest.text(["pdfimages", "-all", "in.pdf", "image"]);
    const photo = await guest.fs.readFile("/tmp/image-000.jpg");
    assert.deepEqual([...photo.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  });

  await t.test("draws pages", async () => {
    // At 72 pixels to the inch a point is a pixel.
    await guest.text(["pdftoppm", "-r", "72", "in.pdf", "page"]);
    const pixels = async (path: string) => {
      const image = await guest.fs.readFile(path);
      const header = "P6\n200 200\n255\n";
      assert.equal(new TextDecoder().decode(image.subarray(0, header.length)), header);
      return (x: number, y: number) => {
        const at = header.length + 3 * (y * 200 + x);
        return [...image.subarray(at, at + 3)];
      };
    };
    const first = await pixels("/tmp/page-1.ppm");
    assert.deepEqual(first(40, 160), [255, 0, 0]);
    assert.deepEqual(first(100, 100), [255, 255, 255]);
    // The text is black, in a font from the document.
    let dark = 0;
    for (let y = 18; y < 45; y++) for (let x = 18; x < 120; x++) if (first(x, y)[0]! < 64) dark++;
    assert.ok(dark > 150 && dark < 1500, `${dark} dark pixels`);
    // The photo.
    const second = await pixels("/tmp/page-2.ppm");
    assert.notDeepEqual(second(70, 85), [255, 255, 255]);

    await guest.text(["pdftoppm", "-r", "72", "-png", "-f", "1", "-l", "1", "in.pdf", "page"]);
    const png = await guest.fs.readFile("/tmp/page-1.png");
    assert.equal(new TextDecoder().decode(png.subarray(1, 4)), "PNG");
  });

  await t.test("splits, joins and converts", async () => {
    await guest.text(["pdfseparate", "in.pdf", "part-%d.pdf"]);
    await guest.text(["pdfunite", "part-2.pdf", "part-1.pdf", "part-2.pdf", "joined.pdf"]);
    assert.match(await guest.text(["pdfinfo", "joined.pdf"]), /^Pages: +3$/m);
    assert.equal(
      await guest.text(["pdftotext", "-f", "2", "-l", "2", "joined.pdf", "-"]),
      "Größe one\n\n\f",
    );
    await guest.text(["pdftops", "in.pdf", "out.ps"]);
    assert.match(await guest.fs.readTextFile("/tmp/out.ps"), /^%!PS-Adobe-3\.0/);
  });

  await t.test("reports a file that is not a PDF", async () => {
    await guest.fs.writeTextFile("/tmp/not.pdf", "hello\n");
    const { status } = await guest.run(["pdfinfo", "/tmp/not.pdf"]);
    assert.equal(status.code, 1);
  });
});

// Upstream's other tests need Qt, NSS or GPGME.
test("poppler passes its own tests of embedding images", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "poppler-check",
      src: tree({ "/": src, "/samples": samples }),
      buildDeps: [freetype(), libjpegTurbo().dev, pkgconf()],
      // The arguments are in upstream's test/CMakeLists.txt. malformed.png is
      // left out: libpng's longjmp() should skip the destructors in the function
      // that called setjmp(), but LLVM runs them for WebAssembly, so Poppler
      // frees the image twice. Only signing a document uses that function.
      build: `
        ${configure}
        make -j2 image-embedding
        sed -n 's|.*COMMAND ..IMAGE_EMBEDDING_PATH. ..INPUT_PDF. ..IMG_DIR./||p' \\
          test/CMakeLists.txt | grep -v '^malformed.png ' >cases
        while read -r image options; do
          ./image-embedding samples/unittestcases/xr01.pdf \\
            "samples/unittestcases/images/$image" $options
          echo "ok $image" >>"$out/log"
        done <cases
      `,
    },
    options,
  );
  assert.equal(log.match(/^ok /gm)?.length, 14);
});
