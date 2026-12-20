// SPDX-License-Identifier: MIT

import type { Mount, MountSource } from "../guest/agent.ts";

/**
 * The canonical Lowland system image, or your own, as the root of the guest
 * agent's mount table, beneath a writable overlay.
 *
 * Without a source this is the canonical image: an EROFS filesystem that
 * contains BusyBox, apk-tools, and CA certificates. apk in it installs signed
 * packages from the public Lowland repository once the machine has
 * networking. Pass a disk or a shared filesystem to bring your own root.
 *
 * The image is opened read-only and mounted beneath a temporary writable
 * layer in guest memory, so the guest can write to its root, but the image
 * never changes and the writes last only as long as the machine. To keep
 * writes to an ext4 image, use a mount entry of your own instead, such as
 * `{ path: "/", source: "app.ext4", type: "ext4" }`.
 *
 * Custom sources are opened at boot. Linux tries the block filesystems
 * supported by the running kernel. To specify a type, pass an explicit
 * mount entry to the guest agent or to `Linux.create()`.
 *
 * Node reads files on demand, so a machine only loads the blocks the guest
 * touches. Fetched images, including the canonical image in browsers, are
 * downloaded once and shared between machines.
 *
 * @example Boot the canonical image with the guest agent
 * ```ts
 * const guest = guestAgent({ mounts: [rootImage()] });
 * await using machine = await bootMachine({ cpus: 1, plugins: [guest] });
 * ```
 *
 * @example Boot an image from a file
 * ```ts
 * const guest = guestAgent({ mounts: [rootImage("app.erofs")] });
 * ```
 */
export function rootImage(source?: MountSource): Mount {
  if (source === undefined) {
    // Keep the URL here so machine and guest can be bundled without an image.
    return {
      path: "/",
      source: new URL("../../assets/rootfs.erofs", import.meta.url),
      type: "erofs",
      mode: "overlay",
    };
  }
  return { path: "/", source, mode: "overlay" };
}
