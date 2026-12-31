// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

/** The part of S3's API that s3Store() uses. `busy` counts requests still to refuse. */
export async function s3_server(t: TestContext) {
  const files = new Map<string, Buffer>();
  const requests: string[] = [];
  const state = { files, requests, busy: 0, env: {} as Record<string, string> };
  const server = createServer(async (request, response) => {
    const { method, url = "", headers } = request;
    const body = Buffer.concat(await request.toArray());
    const answer = (status: number, data?: Buffer) => response.writeHead(status).end(data);
    requests.push(`${method} ${url}`);
    if (state.busy > 0) return (state.busy--, answer(503));
    if (!headers.authorization?.startsWith("AWS4-HMAC-SHA256 Credential=reader/"))
      return answer(403);
    if (method === "PUT") {
      const hash = createHash("sha256").update(body).digest("hex");
      if (headers["x-amz-content-sha256"] !== hash) return answer(400);
      // S3 refuses an upload that doesn't say how long it is.
      if (headers["content-length"] !== String(body.length)) return answer(411);
      files.set(url, body);
      return answer(200);
    }
    const file = files.get(url);
    if (!file) return answer(404);
    return answer(200, method === "HEAD" ? undefined : file);
  }).listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  assert.ok(server.address());
  state.env = {
    AWS_ACCESS_KEY_ID: "reader",
    AWS_SECRET_ACCESS_KEY: "secret",
    AWS_ENDPOINT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
  return state;
}
