import { host, union } from "lowland/build";
import * as pkgs from "lowland/pkgs";
import { boot } from "./boot.ts";
export const hello = pkgs.lib.pkg(() => ({
  name: "hello", version: "1", src: host(new URL("./src5/", import.meta.url)),
  build: `cc -O2 hello.c -o hello && install -Dm755 hello "$out/usr/bin/hello"`,
}));
const { machine, guest } = await boot(union(pkgs.busybox(), hello()));
await using _ = machine;
const r = await guest.run(["hello"]);
console.log(r.status, new TextDecoder().decode(r.stdout));
