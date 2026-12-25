// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, imagemagick, lib } from "../../index.ts";

test("magick converts, resizes and compares images", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), imagemagick()), options);
  const identify = (file: string) => guest.text(["identify", "-format", "%m %w %h", file]);

  await guest.text(["magick", "-size", "640x480", "plasma:red-blue", "-seed", "1", "in.png"]);
  assert.equal(await identify("in.png"), "PNG 640 480");
  for (const [file, format] of [
    ["out.jpg", "JPEG"],
    ["out.webp", "WEBP"],
    ["out.gif", "GIF"],
    ["out.bmp", "BMP"],
  ]) {
    await guest.text(["magick", "in.png", file!]);
    assert.equal(await identify(file!), `${format} 640 480`);
    // The normalised error is in brackets. GIF has 256 colours.
    const { stderr } = await guest.run(["compare", "-metric", "RMSE", "in.png", file!, "null:"], {
      cwd: "/tmp",
    });
    const error = Number(/\((.*)\)/.exec(new TextDecoder().decode(stderr))?.[1]);
    assert.ok(error < 0.05, `${file}: ${error}`);
  }

  await guest.text(["magick", "in.png", "-thumbnail", "160x160", "thumb.jpg"]);
  assert.equal(await identify("thumb.jpg"), "JPEG 160 120");

  // Pixels that don't depend on rounding.
  await guest.text([
    "magick",
    "-size",
    "2x1",
    "xc:red",
    "xc:lime",
    "-append",
    "-rotate",
    "90",
    "-depth",
    "8",
    "p.ppm",
  ]);
  const pixels = await guest.fs.readFile("/tmp/p.ppm");
  assert.deepEqual([...pixels.subarray(-12)], [0, 255, 0, 255, 0, 0, 0, 255, 0, 255, 0, 0]);
});
