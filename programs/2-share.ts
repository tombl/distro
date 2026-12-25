import { fileSystemDevice } from "lowland/machine";
import { NodeFS } from "lowland/node";
import { boot } from "./boot.ts";
const { machine, guest } = await boot(undefined, [fileSystemDevice(new NodeFS("./share"), { tag: "share", cache: false })]);
await using _ = machine;
await guest.mount("share", "/mnt", { type: "virtiofs" });
const r = await guest.run(["sh", "-c", "cat /mnt/a.txt && echo from the guest > /mnt/b.txt && ls -l /mnt"]);
console.log(r.status, new TextDecoder().decode(r.stdout), new TextDecoder().decode(r.stderr));
