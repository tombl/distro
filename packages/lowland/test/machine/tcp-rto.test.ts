// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { TcpRto } from "../../src/machine/network/tcp-rto.ts";

test("RTO backs off across segments until a new RTT sample arrives", () => {
  const rto = new TcpRto();
  assert.equal(rto.current, 1_000);
  rto.sample(20);
  assert.equal(rto.current, 200);
  rto.backoff();
  assert.equal(rto.current, 400);
  rto.backoff();
  assert.equal(rto.current, 800);
  // Acknowledging a retransmission gives no usable RTT sample. The next
  // segment therefore starts at the backed-off interval.
  assert.equal(rto.current, 800);
  rto.sample(20);
  assert.equal(rto.current, 200);
});

test("RTO is capped and a retransmitted SYN begins data transfer at 3 seconds", () => {
  const rto = new TcpRto();
  for (let attempt = 0; attempt < 8; attempt++) rto.backoff();
  assert.equal(rto.current, 60_000);
  rto.after_retransmitted_syn();
  assert.equal(rto.current, 3_000);
});
