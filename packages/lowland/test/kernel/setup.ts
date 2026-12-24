// SPDX-License-Identifier: MIT

import { probes } from "./probe.ts";

/** Builds the probes once, before the test files that share them start together. */
export async function globalSetup() {
  await probes();
}
