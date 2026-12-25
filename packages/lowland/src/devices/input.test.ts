// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { guest_test } from "../../test/guest.ts";
import { inputDevices } from "./input.ts";
import {
  ABS_X,
  ABS_Y,
  BTN_LEFT,
  EV_ABS,
  EV_KEY,
  EV_REL,
  EV_SYN,
  REL_WHEEL,
} from "./input_codes.ts";

guest_test("a guest names input devices and reads their events in order", async (_t, fixture) => {
  const { keyboard, pointer, touch } = inputDevices();
  const guest = await fixture.spawn([keyboard, pointer, touch]);
  const names = await guest.run(["sh", "-c", "cat /sys/class/input/event*/device/name"]);
  assert.equal(
    new TextDecoder().decode(names.stdout),
    "Lowland keyboard\nLowland pointer\nLowland touchscreen\n",
  );

  // An event is 16 bytes: 8 for the time, then its type, code and value.
  const child = await guest.exec(["sh", "-c", "exec 3</dev/input/event1; echo; head -c 96 <&3"]);
  const reader = child.stdout.getReader();
  const output: number[] = [];
  const read = async () => {
    const { done, value } = await reader.read();
    if (!done) output.push(...value);
    return !done;
  };
  // The kernel keeps events only for programs that have the device open.
  while (output.length === 0 && (await read()));
  pointer.send([
    [EV_ABS, ABS_X, 1234],
    [EV_ABS, ABS_Y, 5678],
  ]);
  pointer.send([[EV_KEY, BTN_LEFT, 1]]);
  pointer.send([]);
  pointer.send([[EV_REL, REL_WHEEL, -1]]);
  while (output.length < 1 + 96 && (await read()));
  assert.equal((await child.status).success, true);

  const view = new DataView(Uint8Array.from(output).buffer, 1);
  const events = Array.from({ length: 6 }, (_, i) => [
    view.getUint16(i * 16 + 8, true),
    view.getUint16(i * 16 + 10, true),
    view.getInt32(i * 16 + 12, true),
  ]);
  assert.deepEqual(events, [
    [EV_ABS, ABS_X, 1234],
    [EV_ABS, ABS_Y, 5678],
    [EV_SYN, 0, 0],
    [EV_KEY, BTN_LEFT, 1],
    [EV_SYN, 0, 0],
    [EV_REL, REL_WHEEL, -1],
  ]);
});
