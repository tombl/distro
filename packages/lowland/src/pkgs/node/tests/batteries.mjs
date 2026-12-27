// SPDX-License-Identifier: MIT
// Exits with an error if one of Node's libraries doesn't work.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import zlib from "node:zlib";

await fs.writeFile("/tmp/file", "contents");
assert.equal(await fs.readFile("/tmp/file", "utf8"), "contents");
assert.ok((await fs.readdir("/tmp")).includes("file"));

const data = Buffer.from("compress me ".repeat(1000));
for (const name of ["gzip", "brotliCompress", "zstdCompress"]) {
  const undo = {
    gzip: "gunzip",
    brotliCompress: "brotliDecompress",
    zstdCompress: "zstdDecompress",
  };
  const packed = await promisify(zlib[name])(data);
  assert.ok(packed.length < data.length);
  assert.deepEqual(await promisify(zlib[undo[name]])(packed), data);
}

assert.equal(
  createHash("sha256").update("abc").digest("hex"),
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
);
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
assert.ok(verify(null, data, publicKey, sign(null, data, privateKey)));

const server = http.createServer((request, response) => response.end(request.url));
server.listen(0, "127.0.0.1");
await once(server, "listening");
const body = await new Promise((resolve, reject) => {
  const { port } = server.address();
  http
    .get({ host: "127.0.0.1", port, path: "/path", agent: false }, async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      resolve(text);
    })
    .on("error", reject);
});
assert.equal(body, "/path");
server.close();

const { stdout } = await promisify(execFile)(process.execPath, ["-p", "6 * 7"]);
assert.equal(stdout, "42\n");

const worker = new Worker(
  "const { parentPort, workerData } = require('node:worker_threads');" +
    "Atomics.add(new Int32Array(workerData), 0, 5); parentPort.postMessage('done');",
  { eval: true, workerData: new SharedArrayBuffer(4) },
);
const exited = once(worker, "exit");
assert.deepEqual(await once(worker, "message"), ["done"]);
await exited;
