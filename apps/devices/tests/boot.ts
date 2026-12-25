// Boots a guest from the checkout's sources with a given root image.
import { readFile } from "node:fs/promises";
import {
  blockDevice,
  bootConsole,
  bootMachine,
  consoleDevice,
} from "../../../packages/lowland/src/machine/index.ts";
import { guestAgent } from "../../../packages/lowland/src/guest/index.ts";
export async function boot(
  devices: any[] = [],
  root = process.env.ROOT ?? "/tmp/devices-rootfs",
  args: string[] = [],
) {
  const image = await readFile(root);
  const out = () =>
    new WritableStream({
      write(c: Uint8Array) {
        process.stderr.write(Uint8Array.from(c));
      },
    });
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: Number(process.env.CPUS ?? 2),
    args: ["loglevel=7", ...args],
    plugins: [
      bootConsole(out()),
      blockDevice({
        capacity: image.byteLength,
        read(o, t) {
          const s = image.subarray(o, o + t.byteLength);
          t.set(s);
          return s.byteLength;
        },
      }),
      agent,
      consoleDevice(null, out()),
      ...devices,
    ],
  });
  const sh = async (script: string, timeout = 30000) => {
    const r = await agent.run(["sh", "-c", script], { signal: AbortSignal.timeout(timeout) });
    const d = new TextDecoder();
    return `[${r.status.code ?? r.status.signal}] ` + d.decode(r.stdout) + d.decode(r.stderr);
  };
  return { agent, machine, sh };
}
