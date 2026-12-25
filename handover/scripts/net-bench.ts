// usage: node net-bench.ts <tree>   prints one JSON line of MB/s
import { pathToFileURL } from "node:url";
const tree = process.argv[2]!;
const load = (p: string) => import(pathToFileURL(`${tree}/packages/lowland/${p}`).href);
const { boot_system } = await load("test/guest.ts");
const { guestAgent } = await load("src/guest/index.ts");
const { createNetwork } = await load("src/network/index.ts");
const MB = 1e6, SIZE = Number(process.env.MIB ?? 48) * 1024 * 1024;
const network = createNetwork({ connectTcp() { throw new Error("no"); }, resolveDns: async () => [] });
async function spawn() {
  const agent = guestAgent();
  const attachment = network.attach(agent);
  const { machine, guest } = await boot_system([attachment], agent);
  return { machine, guest, attachment, agent };
}
const a = await spawn(), b = await spawn();
const connect = async (port: number) => {
  for (;;) try { return await a.attachment.connect({ port }); } catch { await new Promise((r) => setTimeout(r, 20)); }
};
const rate = (start: number) => +(SIZE / MB / ((performance.now() - start) / 1000)).toFixed(1);
// nc may outlive the transfer, so stop at the count instead of at the end of the output.
async function first_line(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(), decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}
const out: Record<string, number> = {};
{ // guest to host
  console.error(`${Math.round(performance.now())} start guest to host ${JSON.stringify(out)}`);
  const c = await a.guest.exec(["sh", "-c", `dd if=/dev/zero bs=64k count=${SIZE / 65536} 2>/dev/null | nc -l -p 9001`]);
  const conn = await connect(9001);
  const start = performance.now(); let n = 0;
  for (const r = conn.readable.getReader(); n < SIZE; ) { const { value, done } = await r.read(); if (done) break; n += value.byteLength; }
  if (n !== SIZE) throw new Error(`short ${n}`);
  out.guest_to_host = rate(start); conn.close(); await c.kill().catch(() => {});
}
{ // host to guest
  console.error(`${Math.round(performance.now())} start host to guest ${JSON.stringify(out)}`);
  const c = await a.guest.exec(["sh", "-c", `nc -l -p 9002 </dev/null | head -c ${SIZE} | wc -c`]);
  const conn = await connect(9002);
  const start = performance.now(); const w = conn.writable.getWriter(); const chunk = new Uint8Array(65536);
  for (let n = 0; n < SIZE; n += chunk.length) await w.write(chunk);
  await w.close();
  const text = await first_line(c.stdout);
  if (Number(text) !== SIZE) throw new Error(`short ${text}`);
  out.host_to_guest = rate(start);
}
{ // guest to guest
  console.error(`${Math.round(performance.now())} start guest to guest ${JSON.stringify(out)}`);
  const c = await b.guest.exec(["sh", "-c", `nc -l -p 9003 </dev/null | head -c ${SIZE} | wc -c`]);
  await new Promise((r) => setTimeout(r, 300));
  const start = performance.now();
  await a.guest.exec(["sh", "-c", `dd if=/dev/zero bs=64k count=${SIZE / 65536} 2>/dev/null | nc ${b.attachment.address} 9003`]);
  const text = await first_line(c.stdout);
  if (Number(text) !== SIZE) throw new Error(`short ${text}`);
  out.guest_to_guest = rate(start);
}
{ // vsock, through the agent: a command's output
  console.error(`${Math.round(performance.now())} start vsock ${JSON.stringify(out)}`);
  const start = performance.now();
  const { stdout } = await a.guest.run(["dd", "if=/dev/zero", "bs=64k", `count=${SIZE / 65536}`]);
  if (stdout.byteLength !== SIZE) throw new Error("short");
  out.vsock_stdout = rate(start);
}
console.log(JSON.stringify(out));
process.exit(0);
