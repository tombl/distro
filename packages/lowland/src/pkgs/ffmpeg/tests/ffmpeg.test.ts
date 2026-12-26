// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, ffmpeg, lib } from "../../index.ts";

const BITEXACT = "-fflags +bitexact -flags +bitexact";
const VIDEO = "-f lavfi -i testsrc2=size=320x240:rate=25:duration=2";
const AUDIO = "-f lavfi -i sine=frequency=1000:sample_rate=48000:duration=2";

/** What the last `name:value` in FFmpeg's log says, such as a filter's average. */
function measured(log: string, name: string): number {
  const value = [...log.matchAll(new RegExp(`${name}:\\s*(-?[0-9.]+|inf)`, "g"))].at(-1)?.[1];
  assert.ok(value, `no ${name} in:\n${log}`);
  return value === "inf" ? Infinity : Number(value);
}

test("ffmpeg encodes, decodes and filters", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), ffmpeg()), options, { cpus: 4 });
  const run = (args: string) =>
    guest.sh(`ffmpeg -nostdin -hide_banner -y ${args} >log 2>&1 || { cat log; exit 1; }; cat log`);

  // x264 has faster assembly on x86-64 that gives slightly different results,
  // unless it is told not to.
  await t.test("H.264, with the same bytes as on x86-64", async () => {
    await run(
      `${VIDEO} -c:v libx264 -x264-params cpu-independent=1 -threads 4 -pix_fmt yuv420p ${BITEXACT} a.h264`,
    );
    assert.equal(
      await guest.text(["md5sum", "a.h264"]),
      "2a560c07594f4b0bf1b67b37729223e4  a.h264\n",
    );
    await run(`-i a.h264 -threads 4 -f framemd5 ${BITEXACT} a.md5`);
    assert.equal(
      await guest.text(["md5sum", "a.md5"]),
      "090989052d0f3400d1d3a881852bd033  a.md5\n",
    );
  });

  await t.test("VP9, with threads", async () => {
    await run(`${VIDEO} -c:v libvpx-vp9 -row-mt 1 -threads 4 -cpu-used 5 -b:v 1M a.webm`);
    const log = await run(`-i a.webm ${VIDEO} -lavfi [0:v][1:v]psnr -f null -`);
    assert.ok(measured(log, "average") > 30, log);
  });

  await t.test("a scaled JPEG thumbnail", async () => {
    await run(`-ss 1 -i a.webm -frames:v 1 -vf scale=160:-2 thumb.jpg`);
    const probe = await guest.text([
      "ffprobe",
      "-v",
      "error",
      "-of",
      "csv=p=0",
      "-show_entries",
      "stream=codec_name,width,height",
      "thumb.jpg",
    ]);
    assert.equal(probe, "mjpeg,160,120\n");
  });

  for (const [codec, file] of [
    ["libopus", "a.opus"],
    ["libmp3lame", "a.mp3"],
    ["aac", "a.m4a"],
  ]) {
    await t.test(`sound with ${codec}`, async () => {
      await run(`${AUDIO} -c:a ${codec} -b:a 96k ${file}`);
      // What is left of the tone once its frequency is filtered out, in dB.
      const tone = await run(`-i ${file} -af volumedetect -f null -`);
      const rest = await run(
        `-ss 0.2 -t 1.5 -i ${file} -af bandreject=f=1000:t=h:w=300,volumedetect -f null -`,
      );
      assert.ok(measured(tone, "mean_volume") - measured(rest, "mean_volume") > 15, rest);
    });
  }
});
