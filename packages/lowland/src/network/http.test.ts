// The rest of the HTTP layer is tested by exchanging messages with node:http
// (differential.test.ts) and with a server in a guest (fetch-to-http.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { ByteReader } from "./http.ts";

function reader(text: string) {
  return new ByteReader(new Blob([text]).stream());
}

test("message heads and lines have a maximum size", async () => {
  const header = (length: number) => `GET / HTTP/1.1\r\nX-Junk: ${"a".repeat(length)}\r\n\r\n`;
  await assert.rejects(reader(header(70_000)).head(), /HTTP head too large/);
  const lines = reader(header(9_000));
  assert.equal(await lines.line(), "GET / HTTP/1.1");
  await assert.rejects(lines.line(), /HTTP line too long/);
});
