// SPDX-License-Identifier: MIT
import {
  Artifact,
  fetch,
  file,
  image,
  merge,
  select,
  symlink,
  tree,
  union,
} from "../../packages/lowland/src/build/index.ts";
import { derive } from "../../packages/lowland/src/build/value.ts";
import { packTree, type PackNode } from "../../packages/lowland/src/erofs/index.ts";
import { members, tar } from "./archive.ts";
import packages from "./alpine.lock.json" with { type: "json" };

function unpack(bytes: ArrayBuffer) {
  const parts = members(Buffer.from(bytes));
  if (parts.length !== 3) throw Error("expected signed APK v2");
  const root = new Map<string, PackNode>();
  const files = new Map<string, PackNode>();
  // Only the data member. The earlier members contain signatures, metadata and scripts.
  for (const { name, type, target, body, mode } of tar(parts[2]!.data)) {
    const path = name.replace(/\/$/, "").split("/");
    if (path.some((x) => !x || x === "." || x === "..")) throw Error("invalid path " + name);
    let dir = root;
    const last = path.pop()!;
    for (const parent of path) {
      if (!dir.has(parent)) dir.set(parent, { type: "directory", entries: new Map() });
      const entry = dir.get(parent)!;
      if (entry.type !== "directory" || !(entry.entries instanceof Map))
        throw Error("bad parent " + name);
      dir = entry.entries;
    }
    if (dir.has(last)) throw Error("duplicate " + name);
    let entry: PackNode;
    if (type === "5") entry = { type: "directory", mode, entries: new Map() };
    else if (type === "2") entry = { type: "symlink", target };
    else if (type === "1" && files.has(target)) entry = files.get(target)!;
    else if (type === "0")
      entry = { type: "file", mode, data: new Blob([body as Buffer<ArrayBuffer>]) };
    else throw Error("unsupported tar entry " + type + " " + name + " " + target);
    if (entry.type === "file") files.set(name, entry);
    dir.set(last, entry);
  }
  return image(file(packTree({ type: "directory", entries: root })));
}

export function apk(input: Artifact) {
  return new Artifact(
    Object.freeze({
      kind: "derive",
      file: input,
      make: async (blob: Blob) => unpack(await blob.arrayBuffer()),
    } as const),
  );
}

// Reject accidental package collisions. Only real commands may supersede applets.
const isPatch = (p: (typeof packages)[number]) => p.url.includes("/patch-");
const unpackPin = (p: (typeof packages)[number]) => apk(fetch(p.url, p.hash));
const payloads = union(...packages.filter((p) => !isPatch(p)).map(unpackPin));
export const patch = select(unpackPin(packages.find(isPatch)!), "/usr/bin/patch");
const links = derive(select(payloads, "/etc/busybox-paths.d/busybox"), (text) =>
  tree(
    Object.fromEntries(
      text
        .trim()
        .split("\n")
        .map((path) => ["/" + path, symlink("/bin/busybox")]),
    ),
  ),
);
export const alpine = merge(links, payloads);
