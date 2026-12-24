// SPDX-License-Identifier: MIT

// Notification suppression, against a driver that follows Linux's: it kicks
// and takes interrupts only when virtio 1.3 section 2.8.10 says to.

import assert from "node:assert/strict";
import test from "node:test";
import { CompletionWriter, PackedVirtqueue, type VirtqueueChain } from "../../src/virtio/queue.ts";
import { queue_layout } from "./virtio-fixture.ts";

const AVAIL = 1 << 7;
const USED = 1 << 15;
const DESC = 2;
const WRAP = 1 << 15;

function queue(size: number) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const layout = queue_layout(memory, size);
  const writer = new CompletionWriter(memory, layout);
  const device = new PackedVirtqueue(memory, layout, (completion) => writer.write(completion));
  const view = new DataView(memory.buffer);
  let avail = 0;
  let avail_wrap = true;
  let used = 0;
  let used_wrap = true;
  let room = size;
  const event = (address: number) => ({
    position: view.getUint16(address, true) & (WRAP - 1),
    wrap: (view.getUint16(address, true) & WRAP) !== 0,
    flags: view.getUint16(address + 2, true),
  });
  return {
    device,
    writer,
    get room() {
      return room;
    },
    /** Adds `count` chains, and returns whether the device wants to hear of it. */
    add(count: number) {
      const old = avail;
      for (let i = 0; i < count; i++) {
        view.setBigUint64(avail * 16, 0x100n, true);
        view.setUint32(avail * 16 + 8, 1, true);
        view.setUint16(avail * 16 + 14, avail_wrap ? AVAIL : USED, true);
        room--;
        if (++avail === size) [avail, avail_wrap] = [0, !avail_wrap];
      }
      const { position, wrap, flags } = event(layout.device_event);
      if (flags !== DESC) return flags === 0;
      const at = position - (wrap === avail_wrap ? 0 : size);
      const start = old + count >= size ? old - size : old;
      return at >= start && at < avail;
    },
    reap() {
      let reaped = 0;
      for (;;) {
        const flags = view.getUint16(used * 16 + 14, true);
        if (((flags & AVAIL) !== 0) !== used_wrap || ((flags & USED) !== 0) !== used_wrap) break;
        reaped++;
        room++;
        if (++used === size) [used, used_wrap] = [0, !used_wrap];
      }
      return reaped;
    },
    /** Asks for an interrupt once `after` more chains are used. */
    want_interrupt(after = 0) {
      let position = used + after;
      let wrap = used_wrap;
      if (position >= size) [position, wrap] = [position - size, !wrap];
      view.setUint16(layout.driver_event, position | (wrap ? WRAP : 0), true);
      view.setUint16(layout.driver_event + 2, DESC, true);
    },
    refuse_interrupts() {
      view.setUint16(layout.driver_event + 2, 1, true);
    },
  };
}

test("a device is notified only when it has run out of chains", () => {
  const { device, add } = queue(8);
  assert.equal([...device].length, 0);
  assert.equal(add(1), true, "the queue was empty");
  const taken = device[Symbol.iterator]();
  assert.equal(taken.next().done, false);
  assert.equal(add(2), false, "the device is still taking chains");
  assert.equal(taken.next().done, false);
  assert.equal(taken.next().done, false);
  assert.equal(taken.next().done, true);
  assert.equal(add(1), true, "the device found the queue empty");
  assert.equal(add(1), false, "it has already been told");
});

test("a device that stops early is notified of the next chain", () => {
  const { device, add } = queue(8);
  add(2);
  for (const _chain of device) break;
  assert.equal(add(1), true);
});

test("a driver is interrupted only for what it asked for", () => {
  const { device, writer, add, reap, want_interrupt, refuse_interrupts } = queue(4);
  for (let round = 0; round < 9; round++) {
    refuse_interrupts();
    add(3);
    const chains = [...device];
    chains[0]!.release(0);
    assert.equal(writer.take_interrupt(), false, "refused");
    assert.equal(reap(), 1);
    want_interrupt(1);
    chains[1]!.release(0);
    assert.equal(writer.take_interrupt(), false, "too early");
    chains[2]!.release(0);
    assert.equal(writer.take_interrupt(), true);
    assert.equal(writer.take_interrupt(), false, "nothing new");
    assert.equal(reap(), 2);
  }
});

test("chains released together count as one step", () => {
  const { device, writer, add, reap, want_interrupt } = queue(4);
  for (let round = 0; round < 9; round++) {
    add(3);
    const chains = [...device];
    want_interrupt(2);
    device.releaseTogether(() => chains.forEach((chain) => chain.release(0)));
    assert.equal(writer.take_interrupt(), true);
    assert.equal(reap(), 3);
  }
});

test("no notification or interrupt is lost, in any order", () => {
  let seed = 1;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 16) % limit;
  };
  for (const size of [1, 2, 7, 256]) {
    const ring = queue(size);
    const held: VirtqueueChain[] = [];
    let added = 0;
    let reaped = 0;
    let taken = 0;
    for (let i = 0; i < 4000; i++) {
      if (random(2)) {
        const count = random(ring.room + 1);
        const notified = count > 0 && ring.add(count);
        added += count;
        // The device empties the queue at each notification and never else.
        if (notified) {
          const chains = [...ring.device];
          held.push(...chains);
          taken += chains.length;
        }
        assert.equal(taken, added, "the device missed a chain");
      } else {
        const release = () => {
          for (let n = random(held.length + 1); n > 0; n--) held.shift()!.release(0);
        };
        if (random(2)) release();
        else ring.device.releaseTogether(release);
        // The driver empties the queue at each interrupt and never else.
        if (ring.writer.take_interrupt()) reaped += ring.reap();
        ring.want_interrupt();
        assert.equal(reaped + held.length, added, "the driver missed a completion");
      }
    }
    assert.ok(added > size * 100);
  }
});
