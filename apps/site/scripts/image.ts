// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// The live image is separate from the boot files shared with the APK.
const [, , source, out] = process.argv;
if (!source || !out) throw new Error("Usage: image.ts ROOTFS OUT");
const image = readFileSync(source);
// The host refuses larger files.
if (image.length > 25_000_000) throw new Error(`${source} is ${image.length} bytes, over 25 MB`);
const sha = createHash("sha256").update(image).digest("hex");
writeFileSync(`${out}/rootfs-${sha}.erofs`, image);
writeFileSync(`${out}/rootfs.erofs.json`, JSON.stringify({ sha, size: image.length }));
