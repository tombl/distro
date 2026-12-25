# OpenGL ES for guests, drawn by the browser's WebGL2

A prototype. Guest programs link ordinary `libEGL`, `libGLESv2`, `libgbm` and
`libwayland-egl`. The libraries encode GL calls into batches, virtio-gpu's
`SUBMIT_3D` carries them, and the page runs them with Emscripten's
OpenGL-to-WebGL library.

    nix run .#gl-demo      # then open http://localhost:8080

The page boots tinywl, whose wlroots draws with GLES2 too, and some clients.
Drag the gears. Other pages:

- `?run=kmscube&arg=-D&arg=/dev/dri/card0&arg=-A`: GBM, KMS page flips and fences
- `?run=eglgears&env=WIDTH=600,HEIGHT=600`: desktop OpenGL 1, on gl4es
- `?run=share&arg=4&arg=500`: four processes share buffers with a fifth, which
  checks the pixels
- `?run=bench&vsync=0`: the cost of calls, uploads and readback
- `?run=isolation`: what the host refuses

## Parts

| File | What it does |
| --- | --- |
| `generate.mjs` | Writes both ends of the call stream from Khronos' `gl.xml` |
| `guest/gles.c` | State the guest must know to encode calls: client arrays, mapping, pixel sizes |
| `guest/egl.c`, `gbm.c`, `wayland-egl.c` | Windows: full screen, KMS and Wayland |
| `guest/drm.c`, `transport.c` | Batches over `/dev/dri/renderD128`, or vsock without a GPU device |
| `host/lowland-gl.js` | Runs all contexts on one WebGL2 context; shares textures between them |
| `host/renderer.js` | Plugs that into lowland's `gpuDevice({ renderer })` |

## What to know

- There is no shared memory. Pixels stay on the host, and processes pass
  buffers as dma-bufs. Results come back through a memfd that the host writes.
- WebGL contexts cannot share textures, so the host replays a context's state
  when the stream switches to it.
- A GL error can reach the wrong context when several are live, because asking
  after each switch would stall the page.
- Every shared buffer also has guest pages that nothing uses.
- Capability set 63 is not registered with the virtio specification.
- Missing: shared EGL contexts, `glGetUniform*`, `glGetUniformIndices`,
  `glGetSynciv`, program binaries, persistent mapping, reading BGRA, CPU access
  to GBM buffers, sampling a buffer that another process keeps in guest memory.
