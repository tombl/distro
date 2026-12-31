// SPDX-License-Identifier: MIT

import type { FS } from "../devices/fs.ts";

/**
 * Where the directories in `ExecOptions.caches` live between builds, such
 * as `diskScratch()` from `lowland/node`. Unlike a `Store`, a scratch is
 * mutable and holds nothing a build needs: losing it only costs time.
 *
 * Commands write to it directly. What a failed or cancelled command wrote
 * stays, perhaps partly written, and steps running at once see each other's
 * changes. Only use it with tools made for that, which publish files by
 * renaming them into place or check what they read, as ccache does. File
 * locks (`flock` and `fcntl`) don't reach other machines. A full, read-only
 * or failing disk under it fails the step, even if the command carries on.
 */
export interface Scratch {
  /**
   * Opens the directory kept for an id, creating it empty. Each machine
   * opens its own file system, and any number may have one id open.
   */
  open(id: string): Promise<FS<object, unknown>>;
}
