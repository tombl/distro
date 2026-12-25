import { writeFile } from "node:fs/promises";
import { build, file, tree, union } from "lowland/build";
import { diskStore } from "lowland/node";
import * as pkgs from "lowland/pkgs";
const empty = tree({});
const root = union(pkgs.lib.seeds.busybox, pkgs.filesystem(), tree({ "/dev": empty, "/proc": empty, "/sys": empty, "/tmp": empty,
  "/www/index.html": file("<h1>Served by Linux in this tab</h1><img src=pic.svg>"),
  "/www/pic.svg": file(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="teal"/></svg>`) }));
const disk = await (await build(root, { store: diskStore() })).disk();
const bytes = new Uint8Array(disk.capacity); console.log("capacity", disk.capacity, "read", await disk.read(0, bytes));
await writeFile(new URL("system.erofs", import.meta.url), bytes);
