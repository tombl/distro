import { guestAgent, MountFlags } from "lowland/guest";
import { blockDevice, consoleDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import { createNetwork, guestFetchHandler } from "lowland/network";
import { serveGuest } from "@lowland/bridge-site/client";
import { hubOrigin } from "./hub.js";

Object.assign(window, { bridgeOrigin: hubOrigin });

const status = document.querySelector("#status");
const log = document.querySelector("#log");
if (!status || !log) throw new Error("missing VM status or log");
const decoder = new TextDecoder();
const boot_console = consoleDevice(
  new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
  new WritableStream<Uint8Array>({
    write(chunk) {
      log.textContent += decoder.decode(Uint8Array.from(chunk), { stream: true });
    },
  }),
);

async function bytes(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`failed to fetch ${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// Boot eagerly, then serve: navigating a port origin never starts anything —
// like localhost, it shows what is listening or a connection-refused page.
// Cold tabs opened during boot wait at "Waiting for a VM…" and complete once
// serveGuest comes up. busybox httpd serves on 8080; wait for it to bind so
// the demo's first request doesn't race the server's startup.
(async () => {
  const network = createNetwork({
    connectTcp() {
      throw new Error("outbound TCP is unavailable in this test");
    },
    resolveDns: async () => [],
  });
  const rootfs = await bytes("/rootfs.erofs");
  const root = blockDevice({
    capacity: rootfs.byteLength,
    read(offset, target) {
      target.set(rootfs.subarray(offset, offset + target.byteLength));
      return target.byteLength;
    },
  });
  const agent = guestAgent();
  const attachment = network.attach(agent);
  const machine = await bootMachine({ cpus: 1, devices: [root, agent, boot_console, attachment] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/vda", "/system", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
  await guest.enterRoot("/system");
  const guestFetch = (port: number) => guestFetchHandler(attachment, { port });
  await guest.fs.mkdir("/tmp/www", { recursive: true });
  await guest.fs.writeTextFile("/tmp/www/index.html", "<h1>hello from the guest</h1>\n");
  await guest.fs.mkdir("/tmp/www/cgi-bin");
  await guest.fs.writeTextFile(
    "/tmp/www/cgi-bin/echo",
    `#!/bin/sh
length=\${CONTENT_LENGTH:-0}
printf 'Content-Type: text/plain\\r\\n\\r\\n%s:' "$length"
head -c "$length"
`,
  );
  await guest.fs.chmod("/tmp/www/cgi-bin/echo", 0o755);
  await guest.exec(["httpd", "-f", "-p", "8080", "-h", "/tmp/www"]);
  const httpd = guestFetch(8080);
  for (;;) {
    try {
      await (await httpd(new Request("http://localhost/"))).arrayBuffer();
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  // tcpsvd hands each guest connection to a short HTTP/WS test peer.
  // Echo four-byte messages from the test client, then initiate a clean close.
  await guest.exec([
    "tcpsvd",
    "-c",
    "4",
    "0.0.0.0",
    "8081",
    "sh",
    "-c",
    String.raw`
cr=$(printf '\r')
read -r method path version
while read -r name value; do
  [ "$name" = "$cr" ] && break
  if [ "$name" = Sec-WebSocket-Key: ]; then key=$(printf %s "$value" | tr -d '\r'); fi
done
if [ "$path" != '/echo?test=1' ]; then
  printf 'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n'
  printf '<!doctype html><link rel="icon" href="data:,"><script>window.firstSocket = WebSocket</script><h1>Ready</h1>'
  exit
fi
accept=$(printf '%s%s' "$key" 258EAFA5-E914-47DA-95CA-C5AB0DC85B11 | sha1sum | cut -d' ' -f1 | xxd -r -p | base64)
printf 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\nSec-WebSocket-Protocol: echo\r\n\r\n' "$accept"
set -- $(dd bs=1 count=30 2>/dev/null | od -An -tu1 -v)
for opcode in 130 130 129; do
  [ "$1" = "$opcode" ] && [ "$2" = 132 ] || exit 1
  shift 2
  printf '%b' "$(printf '\\0%03o' "$opcode" 4 "$(($1 ^ $5))" "$(($2 ^ $6))" "$(($3 ^ $7))" "$(($4 ^ $8))")"
  shift 8
done
printf '\210\005\003\350bye'
head -c 11 >/dev/null
`,
  ]);

  serveGuest({
    hub: hubOrigin,
    fetch: guestFetch,
  });
  status.textContent = `serving — open any <port>.bridge.localhost:${new URL(hubOrigin).port} (httpd is on 8080)`;
})().catch((error) => {
  status.textContent = String(error);
  throw error;
});
