// Boots a guest and draws its GL streams on the canvas.
//   ?run=es2gears&env=WIDTH=640,FRAMES=100
//   The default is a Wayland compositor with some clients. Drag the gears.
//   ?clients=es2gears-wayland picks the clients, ?bare starts nothing
//   vsync=0 lets frames run free
import { blockDevice, bootMachine, gpuDevice, inputDevices } from "/lowland/dist/machine/index.js";
import { guestAgent } from "/lowland/dist/guest/index.js";
import { forwardInput } from "/lowland/dist/browser/display.js";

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

const vsync = params.get("vsync") !== "0";
const devices = [];
const { glRenderer } = await import("/host/renderer.js");
const { renderer, sink, lg, gl } = await glRenderer(canvas, { vsync });
const size = {
  width: Number(params.get("width") ?? 1280),
  height: Number(params.get("height") ?? 720),
};
const input = (globalThis.input = inputDevices());
forwardInput(canvas, input);
devices.push(gpuDevice({ ...size, sink, renderer }), input.keyboard, input.pointer);
globalThis.lg = lg;
// What a crashed GPU driver does to the page, for `milliseconds`.
globalThis.loseContext = async (milliseconds = 500) => {
  const extension = gl.getExtension("WEBGL_lose_context");
  extension.loseContext();
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
  extension.restoreContext();
};
let shown = 0;
setInterval(() => {
  document.title = document.querySelector("#rate").textContent =
    `${lg.frames - shown} frames per second`;
  shown = lg.frames;
}, 1000);
const info = gl.getExtension("WEBGL_debug_renderer_info");
log(`host: ${gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)}\n`);

const rootfs = await bytes("/rootfs.erofs");
const root = blockDevice({
  capacity: rootfs.byteLength,
  read(offset, target) {
    const source = rootfs.subarray(offset, offset + target.byteLength);
    target.set(source);
    return source.byteLength;
  },
});
const agent = guestAgent();
const machine = await bootMachine({
  cpus: Number(params.get("cpus") ?? 2),
  plugins: [agent, root, ...devices],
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
