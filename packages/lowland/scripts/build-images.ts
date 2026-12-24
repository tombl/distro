#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Writes the images the package ships into assets/, where its modules load
// them. Tests run it first (--test-global-setup), so they never use an older one.

import { rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as images from "../images.ts";
import { write } from "../test/build.ts";

export async function globalSetup() {
  for (const name of ["rootfs", "builder"] as const) {
    const path = fileURLToPath(new URL(`../assets/${name}.erofs`, import.meta.url));
    // Renamed into place, so nothing running reads half an image.
    const partial = `${path}.${process.pid}`;
    await write(images[name], partial);
    await rename(partial, path);
  }
}

if (import.meta.main) await globalSetup();
