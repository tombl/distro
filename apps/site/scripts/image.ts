// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// The live image is separate from the boot files shared with the APK.
const [, , source, out] = process.argv;
if (!source || !out) throw new Error("Usage: image.ts ROOTFS OUT");
const image = readFileSync(source);
const sha = createHash("sha256").update(image).digest("hex");
writeFileSync(`${out}/rootfs-${sha}.erofs`, image);
writeFileSync(`${out}/rootfs.erofs.json`, JSON.stringify({ sha, size: image.length }));
