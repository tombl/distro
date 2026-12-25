// fork() with IPC, an open socket passed to the child, WebSocket upgrades and
// workers. Prints one line for each.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort } from "node:worker_threads";

const self = fileURLToPath(import.meta.url);
const accept = (key) =>
  createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
// Short messages only; the client's are masked.
function decode(bytes) {
  const length = bytes[1] & 127;
  if (!(bytes[1] & 128)) return bytes.subarray(2, 2 + length).toString();
  return Buffer.from(bytes.subarray(6, 6 + length).map((b, i) => b ^ bytes[2 + (i % 4)])).toString();
}
const encode = (text) => Buffer.concat([Buffer.from([0x81, text.length]), Buffer.from(text)]);
const mask = (text) =>
  Buffer.concat([Buffer.from([0x81, 0x80 | text.length, 1, 2, 3, 4]), Buffer.from(text).map((b, i) => b ^ ((i % 4) + 1))]);

if (!isMainThread) {
  parentPort.on("message", (n) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum = (sum + i * i) % 1000003;
    parentPort.postMessage(sum);
    parentPort.close();
  });
} else if (process.argv[2] === "child") {
  process.on("message", (message, socket) => {
    if (socket) {
      // As VS Code's extension host does: the parent did the upgrade.
      socket.on("data", (data) => socket.write(encode(`child ${decode(data)}`)));
      socket.resume();
      process.send("has the socket");
    } else if (message === "exit") {
      process.disconnect();
    } else {
      process.send({ echo: message });
    }
  });
  process.send("ready");
} else {
  const child = fork(self, ["child"]);
  assert.deepEqual(await once(child, "message"), ["ready", undefined]);
  for (let i = 0; i < 1000; i++) {
    child.send({ i });
    const [reply] = await once(child, "message");
    assert.deepEqual(reply, { echo: { i } });
  }
  console.log("fork() with IPC: 1000 messages each way");

  const server = http.createServer((_, response) => response.end("http"));
  server.on("upgrade", (request, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept(request.headers["sec-websocket-key"])}\r\n\r\n`,
    );
    if (request.url === "/child") child.send("socket", socket);
    else socket.on("data", (data) => socket.write(encode(`parent ${decode(data)}`)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const talk = async (path) => {
    const passed = path === "/child" ? once(child, "message") : undefined;
    const request = http.request({
      host: "127.0.0.1",
      port,
      path,
      headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" },
    });
    request.end();
    const [response, socket] = await once(request, "upgrade");
    assert.equal(response.headers["sec-websocket-accept"], "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    if (passed) assert.deepEqual(await passed, ["has the socket", undefined]);
    for (const text of ["one", "two"]) {
      socket.write(mask(text));
      const [data] = await once(socket, "data");
      assert.equal(decode(data), `${path.slice(1)} ${text}`);
    }
    socket.destroy();
  };
  await talk("/parent");
  console.log("WebSocket upgrade on an http server: works");
  await talk("/child");
  console.log("open net.Socket passed to the child after an upgrade: works");
  server.close();
  child.send("exit");
  assert.deepEqual(await once(child, "exit"), [0, null]);

  const sums = await Promise.all(
    Array.from({ length: 4 }, async () => {
      const worker = new Worker(self);
      const exit = once(worker, "exit");
      worker.postMessage(1000000);
      const [sum] = await once(worker, "message");
      await exit;
      return sum;
    }),
  );
  assert.equal(new Set(sums).size, 1);
  console.log("worker_threads: 4 at once");
  // Needs WebAssembly, which this Node doesn't have.
  const plain = http.createServer((_, response) => response.end("fetched")).listen(0, "127.0.0.1");
  await once(plain, "listening");
  const url = `127.0.0.1:${plain.address().port}/`;
  const fetched = await fetch(`http://${url}`).then((r) => r.text()).catch((e) => `${e.message}: ${e.cause}`);
  console.log(`fetch(): ${fetched}`);
  plain.closeAllConnections();
  plain.close();
}
