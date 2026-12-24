// SPDX-License-Identifier: MIT

// One native turn in a process of its own, as each guest has.

import {
  nativeBoot,
  nativeBuild,
  nativeDownloads,
  nativeHttp,
  type NativeOptions,
  nativeScript,
} from "./native.ts";
import type { Sample } from "./host.ts";

const task = JSON.parse(process.argv[2]!) as {
  kind: "script" | "network" | "build" | "boot";
  reps: number;
  names: string[];
  options: NativeOptions;
};
const { options } = task;
let samples: Sample[];
let micro = {};
if (task.kind === "script") ({ samples, micro } = nativeScript(options, task.reps, task.names));
else if (task.kind === "network")
  samples = [...nativeDownloads(options), ...(await nativeHttp(options))];
else if (task.kind === "build") samples = nativeBuild(options);
else samples = [await nativeBoot(options)];
console.log(JSON.stringify({ samples, micro }));
process.exit(0);
