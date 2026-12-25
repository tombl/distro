// SPDX-License-Identifier: MIT
// The systems that test the display with nothing else running.
import type { Artifact } from "../../../../packages/lowland/src/build/index.ts";
import * as pkgs from "../../../../packages/lowland/src/pkgs/index.ts";

/** Just the command that shows a page. */
export const bare: Artifact = pkgs.lib.apk.install([pkgs.busybox(), pkgs.view()]);

/** A program that serves its own page. */
export const python: Artifact = pkgs.lib.apk.install([pkgs.busybox(), pkgs.pythonView()]);
