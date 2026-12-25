// Boots a guest and draws its GL streams on the canvas.
//   ?run=es2gears&env=WIDTH=640,FRAMES=100
//   The default is a Wayland compositor with some clients. Drag the gears.
//   ?clients=es2gears-wayland picks the clients, ?bare starts nothing
//   vsync=0 lets frames run free; gpu=0 leaves out virtio-gpu, so vsock carries GL
import { blockDevice, bootMachine, gpuDevice, inputDevices } from "/lowland/dist/machine/index.js";
import { guestAgent } from "/lowland/dist/guest/index.js";
import { forwardInput } from "/lowland/dist/browser/display.js";
import create from "/build/lowland-gl.mjs";

const GL_PORT = 7070;
const params = new URLSearchParams(location.search);
const canvas = document.querySelector("#screen");
const element = document.querySelector("#log");
const log = (text) => {
  element.textContent += text;
};
const bytes = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

const gpu = params.get("gpu") !== "0";
const vsync = params.get("vsync") !== "0";
const devices = [];
let lg, gl;
if (gpu) {
  const { glRenderer } = await import("/host/renderer.js");
  const { renderer, sink, ...rest } = await glRenderer(canvas, { vsync });
  ({ lg, gl } = rest);
  const size = {
    width: Number(params.get("width") ?? 1280),
    height: Number(params.get("height") ?? 720),
  };
  const input = (globalThis.input = inputDevices());
  forwardInput(canvas, input);
  devices.push(gpuDevice({ ...size, sink, renderer }), input.keyboard, input.pointer);
} else {
  ({ lg } = await create());
  gl = lg.init(canvas);
}
globalThis.lg = lg;
let shown = 0;
setInterval(() => {
  document.title = document.querySelector("#rate").textContent =
    `${lg.frames - shown} frames per second`;
  shown = lg.frames;
}, 1000);
const info = gl.getExtension("WEBGL_debug_renderer_info");
log(`host: ${gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)}\n`);

async function serve(connection) {
  const client = lg.create();
  try {
    for (;;) {
      const header = await connection.readExactly(8);
      if (header.byteLength < 8) return;
      const view = new DataView(header.buffer, header.byteOffset, 8);
      const length = view.getUint32(0, true);
      const reply_length = view.getUint32(4, true);
      const batch = length ? await connection.readExactly(length) : new Uint8Array();
      const reply = lg.execute(client, batch, reply_length);
      if (reply_length) await connection.write(reply.slice());
    }
  } catch (error) {
    log(`GL stream failed: ${error.stack}\n`);
    throw error;
  } finally {
    lg.destroy(client);
  }
}

const rootfs = await bytes("/rootfs.erofs");
const root = blockDevice({
  capacity: rootfs.byteLength,
  read(offset, target) {
    const source = rootfs.subarray(offset, offset + target.byteLength);
    target.set(source);
    return source.byteLength;
  },
});
// The agent owns the machine's only vsock device, so borrow it as it is added.
const borrow = {
  configure(setup) {
    const { add } = setup.devices;
    setup.devices.add = (...devices) => {
      for (const device of devices) device.listen?.(GL_PORT, serve);
      add(...devices);
    };
  },
};
const agent = guestAgent();
const machine = await bootMachine({
  cpus: Number(params.get("cpus") ?? 2),
  plugins: [borrow, agent, root, ...devices],
});
globalThis.machine = machine;
machine.closed.catch((error) => log(`machine failed: ${error.stack}\n`));

globalThis.run = async (program, env = "", args = []) => {
  const path = `/tmp/${program}`;
  await agent.fs.writeFile(path, await bytes(`/build/${program}`), { mode: 0o755 });
  await agent.fs.chmod(path, 0o755);
  const child = await agent.exec([
    "env",
    "EGL_STATS=1",
    ...env.split(",").filter(Boolean),
    path,
    ...args,
  ]);
  let output = "";
  const pipe = (stream) =>
    stream.pipeTo(
      new WritableStream({
        write(chunk) {
          const text = new TextDecoder().decode(chunk.slice());
          output += text;
          log(text);
        },
      }),
    );
  const [status] = await Promise.all([child.status, pipe(child.stdout), pipe(child.stderr)]);
  log(`${program}: ${JSON.stringify(status)}\n`);
  return { status, output };
};
globalThis.unpack = async (archive, directory) => {
  await agent.fs.writeFile("/tmp/archive.tar", await bytes(`/build/${archive}`));
  const { status, stderr } = await agent.run([
    "sh",
    "-c",
    `mkdir -p ${directory} && tar -C ${directory} -xf /tmp/archive.tar && rm /tmp/archive.tar`,
  ]);
  if (!status.success) throw new Error(new TextDecoder().decode(stderr));
};
// Starts a Wayland compositor on the display, with `clients` as a shell command.
globalThis.compositor = async (clients, env = "") => {
  await unpack("wayland.tar", "/tmp/wayland");
  const child = await agent.exec([
    "env",
    "XDG_RUNTIME_DIR=/tmp",
    "LIBSEAT_BACKEND=noop",
    "WLR_RENDERER=gles2",
    "XKB_CONFIG_ROOT=/tmp/wayland/xkb",
    "PATH=/tmp/wayland/bin:/bin",
    ...env.split(",").filter(Boolean),
    "sh",
    "-c",
    'mkdir -p /dev/shm && mount -t tmpfs shm /dev/shm; exec tinywl -s "$0" 2>/tmp/tinywl.log',
    `(${clients}) 2>&1`,
  ]);
  for (const stream of [child.stdout, child.stderr])
    stream.pipeTo(
      new WritableStream({ write: (chunk) => log(new TextDecoder().decode(chunk.slice())) }),
    );
  child.status.then((status) => log(`tinywl: ${JSON.stringify(status)}\n`));
};
globalThis.sh = async (command) => {
  const { stdout } = await agent.run(["sh", "-c", command]);
  return new TextDecoder().decode(stdout);
};
globalThis.ready = true;
if (!params.has("run") && !params.has("bare"))
  params.set(
    "clients",
    params.get("clients") ??
      "glmark2-es2-wayland --data-path /tmp/wayland/glmark2 -s 640x480 --swap-mode fifo --run-forever & sleep 2; weston-simple-shm & sleep 1; es2gears-wayland",
  );
if (params.has("clients")) await compositor(params.get("clients"), params.get("env") ?? "");
if (params.has("run"))
  await globalThis.run(params.get("run"), params.get("env") ?? "", params.getAll("arg"));
