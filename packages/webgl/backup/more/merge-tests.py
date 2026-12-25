import subprocess
show=lambda r:subprocess.check_output(['git','show',r+':packages/lowland/src/devices/gpu.test.ts'],text=True)
ours,theirs=show('HEAD'),show('origin/gui/device-gpu')
def rep(s,a,b):
    assert s.count(a)==1,(s.count(a),a); return s.replace(a,b)
# theirs: run the framebuffer test on both kinds of device
t=rep(theirs,'''import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { type DisplaySink, gpuDevice } from "./gpu.ts";
''','''import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate, setTimeout } from "node:timers/promises";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { attach_devices, close_device } from "../../test/virtio.ts";
import { type DisplaySink, gpuDevice, type GpuRenderer } from "./gpu.ts";

/** A renderer that only runs command buffers. */
const renderer_for = (submit: GpuRenderer["submit"]): GpuRenderer => ({
  capset: 63,
  create_context() {},
  destroy_context() {},
  create_resource() {},
  destroy_resource() {},
  attach_resource() {},
  detach_resource() {},
  submit,
  present() {},
  reset() {},
});
''')
i=t.index('guest_test("a display shows'); j=t.index('guest_test("a guest sees')
body=t[i:j].rstrip()
body=rep(body,'guest_test("a display shows the guest\'s framebuffer and turns off", async (_t, fixture) => {','guest_test(name, async (_t, fixture) => {')
body=rep(body,'gpuDevice({ width: 640, height: 480, sink: screen })','gpuDevice({ width: 640, height: 480, sink: screen, renderer })')
loop='''// Linux copies the framebuffer to the device when it has 3D, and shares its
// pages when it does not.
for (const [name, renderer] of [
  ["a display shows the guest's framebuffer and turns off", undefined],
  ["a display with a renderer shows the same framebuffer", renderer_for(() => {})],
] as const) {
'''+'\n'.join(('  '+l if l else l) for l in body.split('\n'))+'\n}\n\n'
t=t[:i]+loop+t[j:]
# ours: only what follows the imports
o=ours[ours.index('const OK = 0x1100;'):]
o=rep(o,'const OK = 0x1100;','// Guest programs need a GL library for 3D, and Linux chooses what it copies, so\n// the tests below play the driver themselves.\n\nconst OK = 0x1100;')
o=rep(o,'type Submit = GpuRenderer["submit"];\n\n','')
a=o.index('  const renderer: GpuRenderer | undefined'); b=o.index('  t.after(() => close_device(device));')
o=o[:a]+'''  const screen = new Screen();
  const renderer = submit && renderer_for(submit);
  const device = gpuDevice({ width: 64, height: 64, sink: screen, renderer });
'''+o[b:]
o=rep(o,'submit?: Submit)','submit?: GpuRenderer["submit"])')
o=rep(o,'    memory,\n    /** Sends','    memory,\n    screen,\n    /** Sends')
o=rep(o,'const settle = () => new Promise((resolve) => setImmediate(resolve));\n\n','')
o=o.replace('await settle()','await setImmediate()')
o=rep(o,'    const target: GuestBuffer = buffer(resource!);\n    target.write(','    buffer(resource!).write(')
o=rep(o,'const CREATE_BLOB = 0x010c;','const CREATE_2D = 0x0101;\nconst SET_SCANOUT = 0x0103;\nconst FLUSH = 0x0104;\nconst TRANSFER_2D = 0x0105;\nconst ATTACH_BACKING = 0x0106;\nconst CREATE_BLOB = 0x010c;')
o+='''
test("a transfer copies only its rectangle", async (t) => {
  const { memory, screen, send } = drive(t);
  // An 8 by 8 picture whose pixels are 0x00YYXX in red, green and blue. Its
  // memory is in two pieces that meet inside the rectangle's second row.
  const split = 4 * 32 + 3 * 4;
  const second = GUEST_BUFFER + 0x1000;
  for (let i = 0; i < 64; i++) {
    const at = i * 4 < split ? GUEST_BUFFER + i * 4 : second + i * 4 - split;
    new Uint8Array(memory.buffer).set([i % 8, i >> 3, 0, 0], at);
  }
  send(CREATE_2D, words(1, 2, 8, 8));
  send(ATTACH_BACKING, words(1, 2, GUEST_BUFFER, 0, split, 0, second, 0, 256 - split, 0));
  send(SET_SCANOUT, words(0, 0, 8, 8, 0, 1));
  // 3 by 2 pixels at x = 2, y = 3, where the offset is that of the first one.
  const transfer = send(TRANSFER_2D, words(2, 3, 3, 2, 3 * 32 + 2 * 4, 0, 1, 0));
  send(FLUSH, words(0, 0, 8, 8, 1, 0));
  await setImmediate();
  assert.equal(transfer(), OK);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const inside = x >= 2 && x < 5 && y >= 3 && y < 5;
      assert.deepEqual(screen.pixel(x, y), inside ? [0, y, x, 255] : [0, 0, 0, 0], `${x}, ${y}`);
    }
  }
});
'''
open('packages/lowland/src/devices/gpu.test.ts','w').write(t.rstrip()+'\n\n'+o)
