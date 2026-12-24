// SPDX-License-Identifier: MIT

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import {
  build,
  fetch,
  file,
  host,
  prebuilt,
  tree,
} from "../../packages/lowland/src/build/index.ts";
import { diskStore } from "../../packages/lowland/src/node/disk-store.ts";
import { settings } from "../../packages/lowland/src/pkgs/busybox/recipe.ts";
import pin from "../../packages/lowland/src/pkgs/busybox/source.json" with { type: "json" };
import { bootstrap } from "./graph.ts";
import { hostExecutor } from "./host.ts";

const dir = process.argv[2]!;
const store = diskStore(join(dir, "store"));
const local = (name: string) => host(pathToFileURL(join(dir, name)));
const inputs = await build(
  tree({
    "/alpine": prebuilt(await readFile(join(dir, "alpine.hash"), "utf8")),
    "/linux.tar": local("linux.tar"),
    "/rt.tar": local("rt.tar"),
    "/wasm-clang": host(new URL("./wasm-clang", import.meta.url)),
    "/agent.c": host(new URL("../../packages/lowland/agent/agent.c", import.meta.url)),
    "/config": file(settings),
    "/musl": fetch(
      "https://codeload.github.com/tombl/musl/tar.gz/faecef080b0f0afb2280db25714b6ac0e25f2321",
      "sha256-dTQheti69bHIbNCYcxVAmXJEW7CkZrvniUMduJCrt6Y=",
    ),
    "/busybox": fetch(pin.url, pin.integrity),
  }),
  { store },
);
await writeFile(join(dir, "inputs"), inputs.hash!);
const { busybox, smoke, agent } = bootstrap(inputs.hash!);
const mode = process.argv[3];
const result = await build(mode === "guest" ? smoke : mode === "agent" ? agent : busybox, {
  store,
  executors: [hostExecutor],
  onProgress(e) {
    if (e.type === "log") process.stderr.write(e.chunk);
    else console.error(e.type, e.label, e.type === "done" ? [e.cached, Math.round(e.ms)] : "");
  },
});
console.log(result.hash);
if (mode === "agent") {
  await writeFile(
    join(dir, "agent.cpio"),
    new Uint8Array(await (await result.read()).arrayBuffer()),
  );
} else if (result.kind === "tree") {
  const mod = await WebAssembly.compile(await (await result.read("/bin/busybox")).arrayBuffer());
  console.log(WebAssembly.Module.imports(mod), WebAssembly.Module.exports(mod));
} else console.log(await (await result.read()).text());
