// SPDX-License-Identifier: MIT
// The 3D half of lowland's gpuDevice(): runs GL streams from SUBMIT_3D.
import create_gl from "./lowland-gl.js";

/**
 * Draws on `canvas`. Pass the result's `renderer` and `sink` to `gpuDevice`.
 * With `vsync`, a frame's fence signals when the browser next draws.
 */
export async function glRenderer(canvas, { vsync = true } = {}) {
  const lg = create_gl();
  const gl = lg.init(canvas);
  const clients = new Map();
  const next_frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  // Browsers queue GPU work without limit, and then block the page. So a batch
  // is not done until at most BEHIND earlier ones are unfinished on the GPU,
  // which holds up a guest once the virtqueue is full of batches.
  const BEHIND = 8;
  const { fences } = lg;
  let waiting;
  const catch_up = async () => {
    while (fences.length > BEHIND) {
      const status = gl.clientWaitSync(fences[0], gl.SYNC_FLUSH_COMMANDS_BIT, 0);
      if (status === gl.TIMEOUT_EXPIRED) await new Promise((resolve) => setTimeout(resolve));
      else gl.deleteSync(fences.shift());
    }
    waiting = undefined;
  };
  const renderer = {
    capset: 63,
    create_context(id) {
      clients.set(id, lg.create());
    },
    destroy_context(id) {
      lg.destroy(clients.get(id));
      clients.delete(id);
    },
    create_resource(id, _format, width, height) {
      lg.create_resource(id, width, height);
    },
    destroy_resource(id) {
      lg.destroy_resource(id);
    },
    attach_resource(context, id) {
      clients.get(context).resources.add(id);
    },
    detach_resource(context, id) {
      clients.get(context).resources.delete(id);
    },
    submit(context, commands, buffer) {
      const client = clients.get(context);
      const length = lg.stage(client, commands);
      const [reply_resource, reply_length] = lg.header();
      const frames = lg.frames;
      const reply = lg.run(client, 8, length - 8, reply_length);
      if (reply_length) buffer(reply_resource).write(0, reply);
      if (lg.gone) return;
      if (vsync && lg.frames !== frames) return next_frame();
      fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
      if (fences.length > BEHIND) return (waiting ??= catch_up());
    },
    present(id) {
      const { framebuffer, width, height } = lg.resources.get(id);
      lg.show(framebuffer, width, height, true);
      if (vsync) return next_frame();
    },
    reset() {
      for (const id of [...clients.keys()]) renderer.destroy_context(id);
      for (const id of [...lg.resources.keys()]) if (id > 0) lg.destroy_resource(id);
    },
  };
  const sink = {
    present: (picture, dirty) => lg.show_picture(picture, dirty),
    cursor() {},
  };
  return { renderer, sink, lg, gl };
}
