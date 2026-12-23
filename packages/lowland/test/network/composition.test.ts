// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { ethernetNetwork, ipv4Host, fetchToHttp, httpToFetch } from "../../src/network/index.ts";

test("both HTTP adapters compose over Ethernet without Linux or native sockets", async () => {
  using lan = ethernetNetwork();
  using server = ipv4Host(lan, "192.0.2.1/24");
  using client = ipv4Host(lan, "192.0.2.2/24");
  using http = server.listenTcp(
    80,
    httpToFetch(async (request) =>
      Response.json({ url: request.url, body: await request.text() }, { status: 201 }),
    ),
  );
  const handle = fetchToHttp(({ signal }) => client.connect(server.address, { port: 80, signal }));
  const response = await handle(
    new Request("http://app.test/path?a=b", {
      method: "POST",
      body: "hello",
      signal: AbortSignal.timeout(5_000),
    }),
  );
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { url: "https://app.test/path?a=b", body: "hello" });
  await assert.rejects(client.connect(server.address, { port: 443 }), /reset/);
});
