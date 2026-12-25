// SPDX-License-Identifier: MIT
// Draw the PNG icons from favicon.svg: nix shell nixpkgs#librsvg -c node scripts/icons.ts
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const folder = new URL("../public/", import.meta.url);
const edit = (svg: string, from: RegExp, to: string) => {
  if (!from.test(svg)) throw new Error(`favicon.svg has no ${from}`);
  return svg.replace(from, to);
};
const draw = (name: string, size: number, svg: string) =>
  writeFileSync(
    new URL(name, folder),
    execFileSync("rsvg-convert", ["-w", `${size}`, "-h", `${size}`], { input: svg }),
  );

// The tab's 16-pixel drawing depends on a media query, so leave it out here.
let rounded = readFileSync(new URL("favicon.svg", folder), "utf8");
rounded = edit(rounded, /<style>.*?<\/style>/s, "");
rounded = edit(rounded, /<g id="small">.*?<\/g>/s, "");
// iOS and Android cut their own shape, so give them an opaque square.
const square = edit(
  rounded,
  /<rect id="tile"[^>]*>/,
  '<rect width="1024" height="1024" fill="url(#g)"/>',
);
// Android may cut away all but a centred circle, 80% of the width.
const maskable = edit(square, /<g id="art">/, '<g transform="translate(61.44 61.44) scale(.88)">');

draw("icon-192.png", 192, rounded);
draw("icon-512.png", 512, rounded);
draw("apple-touch-icon.png", 180, square);
draw("icon-maskable-512.png", 512, maskable);
