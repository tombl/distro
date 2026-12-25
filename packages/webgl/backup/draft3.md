Programs in a guest that use OpenGL ES 3.0 can draw through the browser's WebGL2. They link ordinary `libEGL`, `libGLESv2` and `libgbm`.

The libraries encode GL calls into batches, virtio-gpu carries the batches, and the page runs them with Emscripten's OpenGL-to-WebGL functions. Khronos' `gl.xml` generates both the encoder and the decoder. Pixels stay on the host, and programs pass buffers to each other as dma-bufs.

**Emscripten isn't part of the build.** `host/emscripten-gl.js` is a copy of its GL functions (MIT licence), written by `update-gl.mjs`. It's marked as vendored, so you can skip it. Taking a newer Emscripten means running that script, which needs Node and Emscripten's source, and reading the diff.

## A program can't reach another's data

Commands hold offsets that nothing checks. In the prototype, a test program used them to read 1,048,565 of the 1,048,576 words that another program had sent. Now each GL context has its own 50 MB heap in the page, so a bad offset only reaches that context's own data. The same test reads 0 words in Chromium, Firefox and WebKit.

## What the heaps cost

Browsers commit only what is used. This is how much the whole browser grew, in MB, with a heap per context and with the prototype's shared heap:

| Contexts, and data each uploads | Chromium | Firefox | WebKit |
|---|---|---|---|
| 1, 1 MB | 30 / 30 | 3 / -30 | 29 / 30 |
| 8, 1 MB | 50 / 51 | -7 / 4 | 50 / 49 |
| 32, nothing | 24 / 27 | -11 / -14 | 34 / 35 |
| 32, 1 MB | 133 / 97 | 86 / 66 | 138 / 94 |
| 8, 12 MB | 328 / 246 | 275 / 195 | 329 / 250 |

Firefox varies by about 30 MB between runs, which hides the small cases.

| | Chromium | Firefox | WebKit |
|---|---|---|---|
| Contexts before the browser refuses | 314 | more than 1,000 | about 600 |
| What the program gets then | `EGL_BAD_ALLOC` | `EGL_BAD_ALLOC` (simulated refusal) | `EGL_BAD_ALLOC` |
| Heaps left after programs exit, or are killed | 0 | 0 | 0 |
| 300 programs in a row, without forcing collection | all run | all run | all run |

After a refusal, existing contexts keep drawing, and new ones work once others end.

## Risks

- **The page can crash if the machine runs out of memory** after the browser has granted a heap. The guest can't get an error for that.
- **Near WebKit's limit the guest can't start any new program**, because every program needs memory from the page.
- **A GL error can reach the wrong program** when several draw at once.
- **One upload can't be larger than about 16 MB.** The program aborts.
- **Real GPUs and Safari are untested.** All of this ran on software WebGL.
- Capability set 63 isn't registered with the virtio specification.
