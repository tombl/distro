// SPDX-License-Identifier: MIT

import type { ImageDirectory, ImageNode } from "../src/erofs.ts";

export const file = (data: string | Uint8Array<ArrayBuffer>, mode?: number): ImageNode => ({
  type: "file",
  mode,
  data: new Blob([data]),
});

export const symlink = (target: string): ImageNode => ({ type: "symlink", target });

export const directory = (entries: Record<string, ImageNode>, mode?: number): ImageDirectory => ({
  type: "directory",
  mode,
  entries: new Map(Object.entries(entries)),
});

/** Every path of a tree, with what is there. */
export async function list(root: ImageNode) {
  const found: Record<string, unknown> = {};
  const visit = async (node: ImageNode, path: string) => {
    if (node.type === "symlink") found[path] = node.target;
    else if (node.type === "directory") {
      found[path] = node.mode ?? 0o755;
      for (const [name, child] of node.entries) await visit(child, `${path}/${name}`);
    } else {
      const data = Buffer.from(await node.data.arrayBuffer());
      found[path] = [node.mode ?? 0o644, data.toString("base64")];
    }
  };
  await visit(root, "");
  return found;
}
