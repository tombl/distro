import { virtioDevice } from "lowland/machine";
import { boot } from "./boot.ts";
let served = 0;
const dice = virtioDevice(() => ({
  id: 4, queues: 1,
  kick(_i, queue) {
    for (const chain of queue) {
      let n = 0;
      for (const { array } of chain) { array.fill(4); n += array.length; }
      served += n; chain.release(n);
    }
  },
}));
const { machine, guest } = await boot(undefined, [dice]);
await using _ = machine;
const r = await guest.run(["sh", "-c", "cat /sys/class/misc/hw_random/rng_current; head -c 8 /dev/hwrng | od -An -tx1"]);
console.log(r.status, new TextDecoder().decode(r.stdout), new TextDecoder().decode(r.stderr), "served", served);
